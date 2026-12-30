'use client';
import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { removeBookmarkList, removeNowPlaying, removeSettingsFromNostr, setNowSync, unattendedDecryptOk, type NostrIdentity } from '@/lib/nostr';
import { quietEnd, quietWaiting, subscribeQuietRecords } from '@/lib/nostr/quiet-record-run';
import { signerKind } from '@/lib/nostr/quiet-signer';
import { storage, STREAM_RECEIPTS_OFFERED, subscribeNostrSettings, subscribeStreamName } from '@/lib/storage';
import { hasNwc } from '@/lib/v4v/nwc-state';
import { sparkAvailable } from '@/lib/v4v/spark';
import { useApp } from '@/lib/store';
import { plainPress, putStep } from '@/lib/page-step';
import { settingsHref } from '@/lib/settings-groups';
import { useWalletChange } from '@/lib/use-wallet-change';
import { NOSTR_SEND_TYPES, maySendToNostr, type NostrSendType, type NostrSendTypeId } from '@/lib/nostr-send';
import { useNostrSend } from '@/lib/use-nostr-send';
import { stopBookmarkSyncTest, stopNowSyncTest, stopQueueSyncTest, useBookmarkSync, useListUnlock, useNostrSync, useNowSync, useQueueSync } from '@/lib/use-nostr-sync';
import { removeQueueFromNostr, switchQueueSyncOff } from '@/lib/queue-sync-run';
import { bookmarkSyncTrouble, switchBookmarkSyncOff } from '@/lib/bookmark-sync-run';
import { QueueSyncButton, queueSyncLine } from '../lists/queue-sync-bar';
import { IS_ALPHA, SETTINGS_SITE } from '@/lib/beta';
import { placeChosen, siteSigner, siteSwitched } from '@/lib/nostr/site-settings-run';
import { CLIPS_ON, CLIP_EVENTS_ON } from '@/lib/clips-flag';
import { MenuRowFrame, OnOffBox, RowChevron } from '../menu-row';
import { ProfileEditor } from '../profile-editor';
import { DEVICE_ONLY, SiteSettingsHead, usePlaceElsewhere, useSiteState } from './site-settings';
import { ChoiceRow, Section, UnderRow } from '../settings/parts';
import { SparkBackupSwitch } from '../spark-backup-switch';
import { StreamedSatsNote, shareNostrOptions } from '../boost-modal/share-nostr-picker';
import { useSharePicker } from '../boost-modal/use-share-picker';
import { StreamReceipts } from '../streaming-settings';
import { LABEL as FAVORITES_MODE_LABEL, useFavoritesMode } from '../favorites-privacy';

/**
 * Settings › Nostr: one row for everything this app sends to Nostr in the person's name, with
 * its state (Chad, 2026-12-21; a page and no longer a screen of the account menu since
 * 2026-12-27). docs/nostr.md, "Nostr settings".
 *
 * Every row shows the ONE value that its own place shows too: the boost choice is the boost
 * window's (`useSharePicker`), Playlists is the box beside SAVE (`useNostrSend`),
 * the Spark backup is the switch of the wallet's own settings (`<SparkBackupSwitch>`), and the
 * favorites and NWC rows open the control that owns them. My mutes and My settings are set here
 * (`lib/use-nostr-sync.ts`). The rows here never decide what is sent: the code that sends reads
 * the same value at the moment it sends.
 */

/** Where a boost note goes, in the words of the settings list. */
export function boostPostWords(): string {
  if (!storage.shareNostr.get()) return 'not posted';
  return storage.shareNostrAs.get() === 'site' ? 'anonymous' : 'my feed';
}

const VISIT_ONLY = ' This visit only: this browser did not keep it.';

/** One switch, with its state in words. */
function SwitchRow({ id, glyph, label, on, onChange, text, warn = false, visitOnly, note, data }: {
  id: string;
  glyph: ReactNode;
  label: string;
  on: boolean;
  onChange: (v: boolean) => void;
  text: string;
  warn?: boolean;
  visitOnly: boolean;
  note?: string;
  data?: Record<`data-${string}`, string>;
}) {
  return (
    <MenuRowFrame
      id={id}
      role="menuitemcheckbox"
      checked={on}
      onClick={() => onChange(!on)}
      data={data}
      glyph={glyph}
      label={label}
      value={`${text}${visitOnly ? VISIT_ONLY : ''}`}
      valueWarn={visitOnly || warn}
      note={note}
      trailing={<OnOffBox on={on} />}
    />
  );
}

const SEND_LABELS: Record<NostrSendTypeId, string> = { playlists: 'Playlists I save', streamed: 'When I stream sats' };

function NostrSendRow({ type, npub }: { type: NostrSendType & { id: NostrSendTypeId }; npub: string }) {
  const [on, setOn, visitOnly] = useNostrSend(type.id, npub);
  return (
    <SwitchRow
      id={`send-${type.id}`}
      data={{ 'data-nostr-send': type.id }}
      glyph={type.glyph}
      label={SEND_LABELS[type.id]}
      on={on}
      onChange={setOn}
      text={on ? type.sends : 'Saved on this site only.'}
      visitOnly={visitOnly}
    />
  );
}

/**
 * The public record of each streamed payment, kind 3369 (alpha only, docs/value-playback.md).
 * It names what goes out and to whom BEFORE it is on, because a record cannot be taken back.
 * While something holds the records back, the row says what: `recordOwner` and `signOne`
 * (lib/nostr/quiet-record-run.ts) mirror these states.
 */
function StreamRecordRow({ type, npub, boosts }: { type: NostrSendType & { id: 'streamed' }; npub: string; boosts: 'self' | 'site' | 'off' }) {
  const [on, setOn, visitOnly] = useNostrSend('streamed', npub);
  const end = useSyncExternalStore(subscribeQuietRecords, quietEnd, () => null);
  const waiting = useSyncExternalStore(subscribeQuietRecords, () => quietWaiting(npub), () => 0);
  const name = useSyncExternalStore(subscribeStreamName, () => storage.streamName.get(), () => 'name');
  const signer = signerKind();
  const frame = { id: 'send-streamed', data: { 'data-nostr-send': 'streamed' }, glyph: type.glyph, label: SEND_LABELS.streamed };
  const amber = 'No public record with Amber: it would open for each streamed payment. Your sats still stream.';
  if (signer === 'amber' && !on) return <MenuRowFrame {...frame} value={amber} />;
  const held = !on ? null
    : signer === 'amber' ? amber
      : boosts !== 'self' ? `Nothing goes out, and nothing is kept for later: “When I boost” is on ${boosts === 'off' ? '“Don’t post”' : '“Anonymous”'}.`
        : name !== 'name' ? 'Nothing goes out, and nothing is kept for later: the name on streamed payments is not “My name” (Wallet and payments).'
          : end === 'no' ? 'Stopped: your signer said no. Turn this off and on to try again.'
            : end === 'other' ? 'Your signer answered with another account. Change the account there. The app asks again the next time you open the app.'
              : end === 'silent' ? 'Your signer did not answer. The app asks it again the next time you open the app.'
                : end === 'relays' ? 'Your relays refused these records. The app tries again the next time you open the app.' : null;
  return (
    <SwitchRow
      {...frame}
      on={on}
      onChange={setOn}
      text={held ?? `${type.sends}${signer === 'local' ? '' : ' If your signer asks each time, choose “always allow” there for kind 3369.'}`}
      warn={!!held}
      visitOnly={visitOnly}
      note={[on && waiting && `${waiting} not sent yet`, DEVICE_ONLY && 'This device only'].filter(Boolean).join(' · ') || undefined}
    />
  );
}

function MuteListRow({ identity }: { identity: NostrIdentity }) {
  const [on, setOn, visitOnly] = useNostrSync('mutes', identity);
  return (
    <SwitchRow
      id="sync-mutes"
      data={{ 'data-nostr-sync': 'mutes' }}
      glyph="⊖"
      label="My mutes"
      on={on}
      onChange={setOn}
      text={on
        ? 'A mute here also mutes in Damus, Primal and other apps.'
        : 'A mute here works on this device only. Your list on Nostr stays as it is.'}
      visitOnly={visitOnly}
    />
  );
}

function AppSettingsRow({ identity }: { identity: NostrIdentity }) {
  const [on, setOn, visitOnly] = useNostrSync('settings', identity);
  const waits = useSyncExternalStore(subscribeNostrSettings, () => storage.settingsWaiting.unsent(identity.npub), () => false);
  // True while a send is on its way, and after one that failed. What a "Don't post" boost kept
  // here goes by no signer's answer, only by a press, so it takes the second text.
  const goes = useSyncExternalStore(subscribeNostrSettings, () => storage.settingsWaiting.any(identity.npub), () => false);
  const waitsText = unattendedDecryptOk() && goes
    ? ' A change made here is not on Nostr yet: it waits for your signer and your relays.'
    : ' A change made here is not on Nostr yet. If your signer asks, approve it. If this line stays, turn this off and on.';
  const { question, trouble } = useSiteState();
  const siteText = !on ? 'They stay on this device. The copy on Nostr is not read or changed.'
    : question ? 'Your devices have different settings.'
      : trouble ? 'The last sync did not work.'
        : `Private, but others can see when they change.${waits ? waitsText : ''}`;
  return (
    <SwitchRow
      id="sync-settings"
      data={{ 'data-nostr-sync': 'settings' }}
      glyph="⚙"
      label="My settings"
      on={on}
      onChange={setOn}
      text={SETTINGS_SITE ? siteText : on
        ? `Your last wallet and your favorites choice, on your other devices too. Only you can read them.${unattendedDecryptOk() ? '' : ' With your signer, this device reads them only when you change one here or turn this on.'}${waits ? waitsText : ''}`
        : 'They stay on this device. The copy on Nostr is not read or changed.'}
      warn={!!SETTINGS_SITE && on && !!(question || trouble)}
      visitOnly={visitOnly}
    />
  );
}

/**
 * "Copies on Nostr": what a switch that is off left there, each with REMOVE FROM NOSTR. Under
 * one row, closed at first: three buttons with their warnings made the longest part of the old
 * screen, for a press that few people ever need.
 */
function CopiesOnNostr({ identity, now, queue, marks }: { identity: NostrIdentity; now: NowSync; queue: QueueSync; marks: BookmarkSync }) {
  const { npub } = identity;
  const [open, setOpen] = useState(false);
  const settingsOn = useSyncExternalStore(subscribeNostrSettings, () => storage.nostrSync.on('settings', npub), () => true);
  const offFirst = (label: string) => (
    <p className="text-[11px] text-muted">{label}: turn its switch off first. While it is on, the next change sends a new copy.</p>
  );
  return (
    <>
      <MenuRowFrame
        id="copies"
        glyph="⌫"
        label="Copies on Nostr"
        value="Remove what this app keeps there for you"
        onClick={() => setOpen(!open)}
        expanded={open}
        controls="nostr-copies"
        trailing={<RowChevron open={open} />}
      />
      {open && (
        <div id="nostr-copies" data-nostr-copies>
          <UnderRow className="space-y-4">
            {settingsOn ? offFirst('My settings') : (
              <RemoveCopy
                id="settings"
                remove={() => removeSettingsFromNostr(identity)}
                after={`${SETTINGS_SITE && siteSigner(npub) !== 'self' ? 'Turn My settings on again and press SYNC NOW to send a new copy.' : 'Turning My settings on again sends one new copy.'} Another device with this switch on can send one too.${SETTINGS_SITE ? ' Your choice about your favorites stays on Nostr, because every version of the app uses it.' : ''}`}
              />
            )}
            {IS_ALPHA && now.state !== 'cannot' && (now.state === 'on' || now.said === 'testing' ? offFirst('My place in an episode') : (
              <RemoveCopy id="now" remove={() => removeNowPlaying(identity)} after="Another device with this switch on sends a new one when you listen there." />
            ))}
            {IS_ALPHA && (queue.state === 'stopped' && queue.said !== 'testing' ? (
              <p className="text-[11px] text-muted">My queue: press TURN SYNC OFF first.</p>
            ) : queue.state !== 'off' || queue.said === 'testing' ? offFirst('My queue') : (
              <RemoveCopy id="queue" remove={() => removeQueueFromNostr(identity)} before="Empties the list on Nostr. Your other devices stop syncing, and each keeps its queue." after="Your other devices stop syncing, and each keeps its queue. Turning this on again makes a new list." />
            ))}
            {BOOKMARKS && marks.state !== 'cannot' && (marks.state === 'stopped' && marks.said !== 'testing' ? (
              <p className="text-[11px] text-muted">Sync my bookmarks: press TURN SYNC OFF first.</p>
            ) : marks.state !== 'off' || marks.said === 'testing' ? offFirst('Sync my bookmarks') : (
              <RemoveCopy id="bookmarks" remove={() => removeBookmarkList(identity)} before="Empties the list on Nostr. Your other devices stop syncing, and each keeps its bookmarks." after="Your other devices stop syncing, and each keeps its bookmarks. Turning this on again sends a new list." />
            ))}
            {sparkAvailable() && <p className="text-[11px] text-muted">Spark wallet backup: its button comes under its own switch, after you turn that off.</p>}
          </UnderRow>
        </div>
      )}
    </>
  );
}

const COPY_NAME = { now: 'My place in an episode', queue: 'My queue', bookmarks: 'My clip bookmarks', settings: 'My settings' } as const;

/**
 * REMOVE FROM NOSTR, for App settings, the now-playing note, the queue and the bookmarks, only while the switch is off: with it on, the next change sends a new
 * copy. The signer is asked by this press alone, and a no or a silence ends in a line here.
 */
function RemoveCopy({ id, remove: removeIt, after, before = 'Replaces the copy on Nostr with an empty one.' }: { id: 'settings' | 'now' | 'queue' | 'bookmarks'; remove: () => Promise<unknown>; after: string; before?: string }) {
  const [state, setState] = useState<'idle' | 'busy' | 'removed' | 'none' | 'failed'>('idle');
  async function remove() {
    setState('busy');
    try {
      setState((await removeIt()) ? 'removed' : 'none');
    } catch {
      setState('failed');
    }
  }
  const said = {
    idle: before,
    busy: 'Your signer may ask you to approve this.',
    removed: `Removed: the copy on Nostr is empty now. ${after}`,
    none: 'There is no copy on Nostr.',
    failed: 'Not removed: your signer or your relays did not accept it.',
  }[state];
  return (
    <div {...{ [`data-${id}-remove`]: state }}>
      <p className="text-base mb-1.5">{COPY_NAME[id]}</p>
      {state !== 'removed' && state !== 'none' && (
        <button type="button" onClick={() => void remove()} disabled={state === 'busy'} aria-label={state === 'busy' ? undefined : `Remove from Nostr: ${COPY_NAME[id]}`} className="btn-ghost">
          {state === 'busy' ? 'REMOVING…' : 'REMOVE FROM NOSTR'}
        </button>
      )}
      <p role="status" className={`text-[11px] ${state === 'failed' ? 'text-nostr' : 'text-muted'} ${state === 'removed' || state === 'none' ? '' : 'mt-1'}`}>{said}</p>
    </div>
  );
}

type NowSync = ReturnType<typeof useNowSync>;
type QueueSync = ReturnType<typeof useQueueSync>;
type BookmarkSync = ReturnType<typeof useBookmarkSync>;

/** Clip bookmarks sync on the alpha site only, where there are clips. */
const BOOKMARKS = IS_ALPHA && CLIPS_ON;

/** "My place in an episode", on all devices (alpha only, `lib/now-sync-run.ts`). */
function NowSyncRow({ npub, now }: { npub: string; now: NowSync }) {
  const { state, said, press, thisVisitOnly } = now;
  const label = 'My place in an episode';
  const elsewhere = usePlaceElsewhere(npub);
  if (state === 'cannot') {
    return (
      <MenuRowFrame
        id="sync-now"
        data={{ 'data-now-sync': 'cannot' }}
        glyph="⏯"
        label={label}
        value={`Not with Amber: it would open again and again while you listen.${elsewhere ? ' Your other devices have it on.' : ''}`}
      />
    );
  }
  const on = state === 'on';
  const why = said === 'testing' ? 'Testing your signer. If it asks, approve it, and choose “always” if you can.'
    : said === 'asks' ? 'Still off: your signer asks you each time. This works only with a signer that answers by itself.'
      : said === 'no' ? 'Still off: your signer said no, did not answer, or cannot encrypt.'
        : state === 'stopped' ? 'Stopped: your signer no longer answers by itself. Turn this on to test it again.'
          : elsewhere ? 'Your other devices have it on: this works only with a signer that answers by itself. Turn this on to test yours.' : null;
  return (
    <SwitchRow
      id="sync-now"
      data={{ 'data-now-sync': said ?? state }}
      glyph="⏯"
      label={label}
      on={on || said === 'testing'}
      onChange={press}
      text={why ?? 'Private, but others can see when you listen.'}
      visitOnly={on && thisVisitOnly}
    />
  );
}

/** "My queue", on all devices (alpha only, `lib/queue-sync-run.ts`). */
function QueueSyncRow({ queue }: { queue: QueueSync }) {
  const { state, status, waiting, said, press, off, sync } = queue;
  const on = state === 'on' || state === 'press';
  const what = 'Private, but others can see when it changes.';
  const text = said === 'testing' ? 'Testing your signer. If it asks, approve it, and choose “always” if you can.'
    : said === 'no' ? 'Still off: your signer said no, did not answer, or cannot encrypt.'
      : said === 'full' ? 'Still off: the storage of this device is full or blocked.'
      : state === 'stopped' ? 'Stopped: your signer no longer answers by itself. Turn this on to test it again, or press SYNC QUEUE.'
        : state === 'press' ? `${what} Your signer is asked only when you press SYNC QUEUE, here or on Up Next. Nothing goes out before that.`
          : on ? `${what} ${queueSyncLine(state, status, waiting) ?? ''}`
            : status.why === 'closed' ? 'The list was removed from Nostr on another device. The queue on this device stays.'
              : `${what} Each device needs this switch on.`;
  return (
    <>
      <SwitchRow
        id="sync-queue"
        data={{ 'data-queue-sync': said ?? state }}
        glyph="☰"
        label="My queue"
        on={on || said === 'testing'}
        onChange={press}
        text={text}
        visitOnly={false}
      />
      {(state === 'press' || state === 'stopped') && (
        <UnderRow>
          <span className="flex flex-wrap gap-2">
            <QueueSyncButton busy={status.busy} onPress={sync} />
            {state === 'stopped' && said !== 'testing' && (
              <button type="button" onClick={off} data-queue-sync-off className="btn-ghost">TURN SYNC OFF</button>
            )}
          </span>
          <p role="status" className="text-[11px] text-muted mt-1">{queueSyncLine(state, status, waiting)}</p>
        </UnderRow>
      )}
    </>
  );
}

/** "Sync my bookmarks": the clip bookmarks, on all devices (alpha only, `lib/bookmark-sync-run.ts`). */
function BookmarkSyncRow({ npub, marks }: { npub: string; marks: BookmarkSync }) {
  const { state, status, said, press } = marks;
  const label = 'Sync my bookmarks';
  const kept = useSyncExternalStore(subscribeNostrSettings, () => storage.bookmarkSync.get(npub) !== null, () => false);
  // The button goes with the press, so the focus goes to the switch.
  const turnOff = () => { switchBookmarkSyncOff(npub); document.querySelector<HTMLElement>('button[data-bookmark-sync]')?.focus(); };
  // One that no press can turn on still has a way off: the account's list goes back to the device.
  const wayOff = (
    <UnderRow>
      <button type="button" onClick={turnOff} data-bookmark-sync-off aria-label="Turn sync off: my bookmarks" className="btn-ghost">TURN SYNC OFF</button>
      <p className="text-[11px] text-muted mt-1">The bookmarks stay on this device, for everybody who uses it.</p>
    </UnderRow>
  );
  if (state === 'cannot') {
    return (
      <>
        <MenuRowFrame id="sync-bookmarks" data={{ 'data-bookmark-sync': 'cannot' }} glyph="⚑" label={label} value="Not with Amber: it would open again and again." />
        {kept && wayOff}
      </>
    );
  }
  const on = state === 'on';
  const what = 'The places you marked for a clip. Private, but others can see that you saved something, and when.';
  const text = said === 'testing' ? 'Testing your signer. If it asks, approve it, and choose “always” if you can.'
    : said === 'asks' ? 'Still off: your signer asks you each time. This works only with a signer that answers by itself.'
      : said === 'no' ? 'Still off: your signer said no, did not answer, or cannot encrypt.'
        : said === 'full' ? 'Still off: the storage of this device is full or blocked.'
          : state === 'stopped' ? 'Stopped: your signer no longer answers by itself. Turn this on to test it again.'
            : on ? `${what} ${bookmarkSyncTrouble(status) ?? ''} Off again, they stay on this device for everybody who uses it.`
              : status.why === 'closed' ? 'The list was removed from Nostr on another device. The bookmarks stay on this device, for everybody who uses it.'
                : `${what} Each device needs this switch on. The bookmarks on this device join the list, and show only while you are signed in.`;
  return (
    <>
      <SwitchRow
        id="sync-bookmarks"
        data={{ 'data-bookmark-sync': said ?? state }}
        glyph="⚑"
        label={label}
        on={on || said === 'testing'}
        onChange={press}
        text={text}
        visitOnly={false}
      />
      {/* `kept` and off: it came on with another signer, and the account still has its own list. */}
      {(state === 'stopped' || (state === 'off' && kept)) && said !== 'testing' && wayOff}
    </>
  );
}

/**
 * "Open private lists without asking", on Settings › Account and key: it is about this device
 * and its signer, and sends nothing. Its default is the signer's (`listDecryptDefault`).
 */
export function ReadingRow({ npub }: { npub: string }) {
  const { on, set, thisVisitOnly } = useListUnlock(npub);
  const signer = storage.signer.get();
  const label = 'Open private lists without asking';
  if (signer === 'amber') {
    // No switch: Amber opens as its own app, so this app never asks it to at a page load
    // (`UnattendedDecryptRefused`), whatever is stored.
    return (
      <MenuRowFrame
        id="list-unlock"
        data={{ 'data-list-unlock': 'amber' }}
        glyph="⚿"
        label={label}
        value="Not with Amber: your private favorites and mutes open when you press “load”."
      />
    );
  }
  return (
    <SwitchRow
      id="list-unlock"
      data={{ 'data-list-unlock': 'switch' }}
      glyph="⚿"
      label={label}
      on={on}
      onChange={set}
      text={on
        ? 'Your private favorites and mutes open when the app starts.'
        : 'They stay closed until you press “load”. That press turns this on again.'}
      visitOnly={thisVisitOnly}
      note={DEVICE_ONLY ? 'This device only' : undefined}
    />
  );
}

/**
 * The NWC wallet's backup. The wallet window owns the switch, because its card holds the
 * connection, the read of the backup on Nostr and the repair. So this row opens that screen.
 */
export function NwcBackupRow({ npub }: { npub: string }) {
  const [, bump] = useState(0);
  useWalletChange(() => bump((n) => n + 1));
  const owed = storage.nwcBackupOwed.get(npub);
  const on = hasNwc() && storage.nwcBackup.get(npub);
  return (
    <MenuRowFrame
      id="nwc-backup"
      glyph="⚡"
      glyphClass="text-bolt"
      label="NWC wallet backup"
      value={owed ? 'The backup of a wallet you disconnected is still on Nostr.'
        : on ? 'On. Your connection, encrypted: only you can read it.' : 'Off. Its switch is in the wallet.'}
      valueWarn={owed}
      onClick={() => useApp.getState().setWalletOpen(true, 'backup')}
      trailing={<RowChevron />}
    />
  );
}

/**
 * The Spark switch, ALWAYS, also with another wallet connected: a Spark wallet that a person
 * opens next sends its encrypted seed by itself, and a relay can keep it, so the "no" must be
 * possible before (security review of #1110). And the backup of an NWC wallet that is connected,
 * or that a Disconnect could not remove.
 */
function WalletBackupRows({ identity }: { identity: NostrIdentity }) {
  const { npub } = identity;
  const [, bump] = useState(0);
  useWalletChange(() => bump((n) => n + 1));
  const nwc = hasNwc();
  return (
    <>
      {/* Not in the iOS app, which has no Spark wallet. */}
      {sparkAvailable() && <SparkBackupSwitch identity={identity} place="menu" />}
      {(nwc || storage.nwcBackupOwed.get(npub)) && <NwcBackupRow npub={npub} />}
    </>
  );
}

export function NostrSettingsScreen({ identity }: { identity: NostrIdentity }) {
  const { applied } = useSiteState();
  const [reset, setReset] = useState<{ n: number; said: string }>({ n: 0, said: '' });
  // Another device changed a setting, or a reset did: every control reads its value again. Not
  // the sync lines, which hold the button that a person just pressed.
  const k = `${applied}:${reset.n}`;
  return (
    // The id stays "posting": this was a screen of the account menu, named so.
    <div data-menu-screen="posting">
      <ProfileRow identity={identity} />
      <PublicPosts key={`posts:${k}`} identity={identity} />
      <SharedLists key={`lists:${k}`} identity={identity} />
      <Section title="The same on all my devices">
        <AppSettingsRow key={`settings:${k}`} identity={identity} />
        <SiteSettingsHead identity={identity} />
        <DeviceRows key={`devices:${k}`} identity={identity} />
      </Section>
      <MoreAboutThis />
      <ResetRow identity={identity} said={reset.said} onReset={(said) => setReset((r) => ({ n: r.n + 1, said }))} />
    </div>
  );
}

/** The one way to the editor (Chad, 2026-12-29: out of the menu, "should be in the Nostr and Lightning settings"). */
function ProfileRow({ identity }: { identity: NostrIdentity }) {
  const [editing, setEditing] = useState(false);
  return (
    <Section title="Your profile">
      <MenuRowFrame id="edit-profile" glyph="◆" label="Edit profile" value="Name, picture, Lightning address" onClick={() => setEditing(true)} trailing={<RowChevron />} />
      {editing && <ProfileEditor identity={identity} onClose={() => setEditing(false)} />}
    </Section>
  );
}

/** The whole answer to "what goes out, and when", closed at first: the rows say what most people ask. */
function MoreAboutThis() {
  const p = 'text-[0.8125rem] leading-normal text-muted mt-2';
  return (
    <details data-nostr-more className="mt-7 border-b border-bone/15 pb-3 [&[open]>summary>span]:rotate-90">
      <summary className="min-h-11 flex items-center justify-between gap-3 cursor-pointer list-none [&::-webkit-details-marker]:hidden text-base">
        More about what is sent
        <span aria-hidden className="text-muted transition-transform motion-reduce:transition-none">›</span>
      </summary>
      <p className={p} data-posting-by-itself>
        While a switch of “The same on all my devices” is on, that data and your lists go out by
        themselves, a moment after a change you make.{' '}
        {SETTINGS_SITE
          ? 'On or off is for this device only, there and for My mutes.'
          : 'Your choices on this page are for this account on this device: another device still sends.'}
      </p>
      {IS_ALPHA && (
        <>
          <p className={p}>
            My place is what you listen to, and where you are in it. Your other devices need the
            switch on too. An episode that you add to your queue in another app comes in too.
          </p>
          <p className={p}>
            While “When I stream sats” is on, a public record goes out by itself after each payment.
          </p>
        </>
      )}
      <p className={p}>
        Likes, replies, reposts, follows, zaps, chat messages{CLIP_EVENTS_ON ? ', a clip you send to Nostr' : ''} and
        profile edits go out only when you press them, and are public.
      </p>
      <p className={p}>
        To show your profile, follows, relays and notes, the app reads them from Nostr. A read
        sends nothing in your name. While My mutes or My settings is off, the app does not read
        that one either.
      </p>
    </details>
  );
}

function PublicPosts({ identity }: { identity: NostrIdentity }) {
  const { npub } = identity;
  const { shareNostr, setShareNostr, shareAs, setShareAs } = useSharePicker(identity);
  const sendTypes = NOSTR_SEND_TYPES.filter((x) => x.offered);
  const options = shareNostrOptions('A public note');
  const choice = shareNostr ? shareAs : 'off';
  return (
    <Section title="Public posts">
      <ChoiceRow
        id="boosts"
        glyph="⚡"
        glyphClass="text-bolt"
        label="When I boost"
        options={options}
        value={choice}
        onChange={(v) => { setShareNostr(v !== 'off'); if (v !== 'off') setShareAs(v); }}
        tone="nostr"
        help={<>
          {options.find((o) => o.value === choice)?.desc}
          {choice === 'self' && ' On a live stream it is also posted in the stream’s chat.'}
        </>}
      >
        <StreamedSatsNote anonymous={choice === 'site'} />
      </ChoiceRow>
      {/* One more choice about boosts goes here, beside the one above. */}
      <StreamReceipts recheck={`${shareNostr}:${shareAs}`} tone="nostr" />
      {/* What a SAVE on this site may also send (Chad, 2026-12-20). Only the types this
          build can send (lib/nostr-send.ts), so none on a site without them. */}
      {sendTypes.map((x) => (x.id === 'streamed'
        ? <StreamRecordRow key={x.id} type={x} npub={npub} boosts={choice} />
        : <NostrSendRow key={x.id} type={x} npub={npub} />))}
    </Section>
  );
}

function SharedLists({ identity }: { identity: NostrIdentity }) {
  const { mode, mounted } = useFavoritesMode();
  return (
    <Section title="Shared with my other Nostr apps">
      <MenuRowFrame
        id="favorites"
        glyph="♡"
        label="My favorites"
        value={!mounted ? null : mode ? FAVORITES_MODE_LABEL[mode] : 'Not chosen yet: asked at your first favorite'}
        href={settingsHref('favorites')}
        onClick={(e) => { if (plainPress(e)) putStep(settingsHref('favorites'), { path: settingsHref('nostr'), label: 'nostr' }); }}
        trailing={<RowChevron />}
      />
      <MuteListRow identity={identity} />
    </Section>
  );
}

function DeviceRows({ identity }: { identity: NostrIdentity }) {
  const now = useNowSync(identity);
  const queue = useQueueSync(identity);
  const marks = useBookmarkSync(identity);
  return (
    <>
      {IS_ALPHA && <NowSyncRow npub={identity.npub} now={now} />}
      {IS_ALPHA && <QueueSyncRow queue={queue} />}
      {BOOKMARKS && <BookmarkSyncRow npub={identity.npub} marks={marks} />}
      <WalletBackupRows identity={identity} />
      <CopiesOnNostr identity={identity} now={now} queue={queue} marks={marks} />
    </>
  );
}

/** Is there a switch on this page whose default is off? The site decides. */
const RESET_TURNS_OFF = IS_ALPHA || STREAM_RECEIPTS_OFFERED || NOSTR_SEND_TYPES.some((x) => x.offered);

/**
 * RESET TO DEFAULTS: the choices of this page only. It writes the values and starts nothing: no
 * read, no signer, no publish. What was changed here while a switch was off waits for the next
 * load, or for the next change of that kind, which reads first as always.
 */
function ResetRow({ identity, said, onReset }: { identity: NostrIdentity; said: string; onReset: (said: string) => void }) {
  const { npub } = identity;
  function resetToDefaults() {
    storage.shareNostr.set(true);
    storage.shareNostrAs.set('self');
    const wasOff = !storage.nostrSync.on('settings', npub);
    const kept = [
      ...(STREAM_RECEIPTS_OFFERED ? [storage.streamReceipts.set(false), storage.streamSummaries.set(false)] : []),
      ...NOSTR_SEND_TYPES.filter((x) => x.offered && maySendToNostr(x.id, npub)).map((x) => storage.nostrSend.set(x.id, npub, false)),
      ...(['mutes', 'settings', 'spark'] as const).filter((id) => !storage.nostrSync.on(id, npub)).map((id) => storage.nostrSync.set(id, npub, true)),
    ];
    // As a press on that switch: read first, then send what changed here.
    if (SETTINGS_SITE && wasOff) siteSwitched(npub);
    if (IS_ALPHA) { stopNowSyncTest(); setNowSync(npub, false); placeChosen(npub, false); stopQueueSyncTest(); switchQueueSyncOff(npub); stopBookmarkSyncTest(); switchBookmarkSyncOff(npub); }
    const edits = storage.muted.edits(npub);
    // With a signer that opens nothing by itself, the "My settings" row says what to do instead.
    const waits = (!!edits && edits.add.length + edits.remove.length > 0) || (unattendedDecryptOk() && storage.settingsWaiting.any(npub));
    onReset(`Done. ${SETTINGS_SITE ? `Settings that sync also change on your other devices.${siteSigner(npub) === 'self' ? '' : ' Press SYNC NOW to send them.'}` : 'Nothing was sent.'}${waits ? ' Changes that waited on this device go out later: the next time you open the app, or with your next change.' : ''}${kept.includes(false) ? VISIT_ONLY : ''}`);
  }
  return (
    <div className="mt-7">
      <button type="button" onClick={resetToDefaults} data-nostr-reset className="btn-ghost">
        RESET TO DEFAULTS
      </button>
      <p className="text-[0.8125rem] leading-normal text-muted mt-2">
        Boosts go to My feed. My mutes{sparkAvailable() ? ', My settings and the Spark wallet backup' : ' and My settings'} go
        on.{RESET_TURNS_OFF && ' Every other switch goes off.'} Your favorites list and the backups on Nostr stay as they are.{SETTINGS_SITE && ' What syncs goes back on your other devices too.'}
      </p>
      <p role="status" className="text-[0.8125rem] text-bone" data-nostr-reset-said>{said}</p>
    </div>
  );
}
