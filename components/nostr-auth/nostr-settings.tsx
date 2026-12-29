'use client';
import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { bookmarkSyncState, listDecryptDefault, nowSyncState, queueSyncState, removeBookmarkList, removeNowPlaying, removeSettingsFromNostr, setNowSync, unattendedDecryptOk, type NostrIdentity } from '@/lib/nostr';
import { storage, STREAM_RECEIPTS_OFFERED, subscribeNostrSettings } from '@/lib/storage';
import { hasNwc } from '@/lib/v4v/nwc-state';
import { sparkAvailable } from '@/lib/v4v/spark';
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
import { DEVICE_ONLY, SiteSettingsHead, SWITCH_ONLY, usePlaceElsewhere, useSiteState } from './site-settings';
import { SparkBackupSwitch } from '../spark-backup-switch';
import { ShareNostrPicker } from '../boost-modal/share-nostr-picker';
import { useSharePicker } from '../boost-modal/use-share-picker';
import { StreamReceipts, receiptsWithheld } from '../streaming-settings';
import { LABEL as FAVORITES_MODE_LABEL, useFavoritesMode } from '../favorites-privacy';

/**
 * "Nostr settings", a screen of the account menu: one row for everything this app sends to
 * Nostr in the person's name, with its state and its default (Chad, 2026-12-21; "Posting to
 * Nostr" before). docs/nostr.md, "Nostr settings".
 *
 * Every row shows the ONE value that its own place shows too: the boost picker is the boost
 * window's (`useSharePicker`), Playlists and Clips are the box beside SAVE
 * (`useNostrSend`), the Spark backup is the switch of the wallet's own settings
 * (`<SparkBackupSwitch>`), the favorites and NWC rows open the control that owns them. Mute
 * list, App settings and "Open my private lists by themselves" are set here
 * (`lib/use-nostr-sync.ts`). The rows here never decide what is sent: the code that sends
 * reads the same value at the moment it sends.
 */

/**
 * The menu row's value: "Boosts: my feed · playlists off · mutes on · settings on · wallet backup on". A row
 * value is a claim: "streaming record on" only when a receipt WOULD publish
 * (`receiptsWithheld`, the test the screen's own notice uses). "Streaming record" is the
 * switch's own title ("Public record of my streaming payments"), one name for one thing.
 */
export function nostrSettingsSummary(identity: NostrIdentity): string {
  const { npub } = identity;
  const boosts = !storage.shareNostr.get()
    ? 'not posted'
    : storage.shareNostrAs.get() === 'site' ? 'anonymous' : 'my feed';
  const receipts = !storage.streamReceipts.get()
    ? []
    : [receiptsWithheld(identity) === 'none' ? 'streaming record on' : 'streaming record on, not published'];
  const onOff = (label: string, on: boolean) => `${label} ${on ? 'on' : 'off'}`;
  return [
    `Boosts: ${boosts}`,
    ...receipts,
    ...NOSTR_SEND_TYPES.filter((x) => x.offered).map((x) => onOff(x.label.toLowerCase(), maySendToNostr(x.id, npub))),
    onOff('mutes', storage.nostrSync.on('mutes', npub)),
    onOff('settings', storage.nostrSync.on('settings', npub)),
    ...(IS_ALPHA ? [onOff('my place', nowSyncState(npub) === 'on'), onOff('queue', ['on', 'press'].includes(queueSyncState(npub))), ...(CLIPS_ON ? [onOff('bookmarks', bookmarkSyncState(npub) === 'on')] : [])] : []),
    ...(sparkAvailable() ? [onOff('wallet backup', storage.nostrSync.on('spark', npub))] : []),
  ].join(' · ');
}

/** The default, and what stays on this device: the setting, or only its switch (`'switch'`). */
type Here = boolean | 'switch';
const noteOf = (dflt: string, here?: Here) => `Default: ${dflt}${here && DEVICE_ONLY ? ` · ${here === 'switch' ? SWITCH_ONLY : DEVICE_ONLY}` : ''}`;

const VISIT_ONLY = ' This visit only: this browser did not keep it.';

/** One switch: the state in words, then the default. */
function SwitchRow({ id, glyph, label, on, onChange, text, visitOnly, dflt, here, data }: {
  id: string;
  glyph: ReactNode;
  label: string;
  on: boolean;
  onChange: (v: boolean) => void;
  text: string;
  visitOnly: boolean;
  dflt: string;
  /** It does not sync, on a site where others do. */
  here?: Here;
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
      valueWarn={visitOnly}
      note={noteOf(dflt, here)}
      trailing={<OnOffBox on={on} />}
    />
  );
}

/** A row that opens the control which owns the setting. */
function OpenRow({ id, glyph, glyphClass, label, value, warn, dflt, here, onClick }: {
  id: string; glyph: ReactNode; glyphClass?: string; label: string; value: string | null; warn?: boolean; dflt: string; here?: Here; onClick: () => void;
}) {
  return (
    <MenuRowFrame
      id={id}
      glyph={glyph}
      glyphClass={glyphClass}
      label={label}
      value={value}
      valueWarn={warn}
      note={noteOf(dflt, here)}
      onClick={onClick}
      trailing={<RowChevron />}
    />
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h5 className="text-[11px] uppercase tracking-widest text-muted mt-5 mb-1.5">{title}</h5>
      {children}
    </section>
  );
}

const Rows = ({ children }: { children: ReactNode }) => <div className="border-t border-bone/15">{children}</div>;

function NostrSendRow({ type, npub }: { type: NostrSendType & { id: NostrSendTypeId }; npub: string }) {
  const [on, setOn, visitOnly] = useNostrSend(type.id, npub);
  return (
    <SwitchRow
      id={`send-${type.id}`}
      data={{ 'data-nostr-send': type.id }}
      glyph={type.glyph}
      label={type.label}
      on={on}
      onChange={setOn}
      text={on ? `On: ${type.sends}` : 'Off: saved on this site only.'}
      visitOnly={visitOnly}
      dflt="off"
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
      label="Mute list"
      on={on}
      onChange={setOn}
      text={on
        ? 'On: a mute here also mutes in Damus, Primal and other apps.'
        : 'Off: a mute here works on this device only. Your list on Nostr stays as it is.'}
      visitOnly={visitOnly}
      dflt="on"
      here="switch"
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
  const siteText = on
    ? `On: the settings of ${SETTINGS_SITE?.toUpperCase()} are the same on your devices, in a private note. Only you can read it, but others can see when your settings change. Who can see your favorites is one choice for every version of the app.${waits ? waitsText : ''}`
    : 'Off: they stay on this device. The copy on Nostr is not read or changed.';
  return (
    <>
      <SwitchRow
        id="sync-settings"
        data={{ 'data-nostr-sync': 'settings' }}
        glyph="⚙"
        label="App settings"
        on={on}
        onChange={setOn}
        text={SETTINGS_SITE ? siteText : on
          ? `On: your last wallet and your favorites choice follow you to your other devices. After a removal, turning this on sends one new copy.${unattendedDecryptOk() ? '' : ' With your signer, this device reads them only when you change one here or turn this on.'}${waits ? waitsText : ''}`
          : 'Off: they stay on this device. The copy on Nostr is not read or changed.'}
        visitOnly={visitOnly}
        dflt="on"
        here="switch"
      />
      {!on && (
        <RemoveCopy
          id="settings"
          remove={() => removeSettingsFromNostr(identity)}
          after={`${SETTINGS_SITE && siteSigner(identity.npub) !== 'self' ? 'Turn this on again and press SYNC NOW to send a new copy.' : 'Turning this on again sends one new copy.'} Another device with this switch on can send one too.${SETTINGS_SITE ? ' Your choice about your favorites stays on Nostr, because every version of the app uses it.' : ''}`}
        />
      )}
    </>
  );
}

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
    <div className="pl-7 py-2 border-b border-bone/15" {...{ [`data-${id}-remove`]: state }}>
      {state !== 'removed' && state !== 'none' && (
        <button type="button" onClick={() => void remove()} disabled={state === 'busy'} aria-label={state === 'busy' ? undefined : `Remove from Nostr: ${{ now: 'my place', queue: 'my queue', bookmarks: 'my bookmarks', settings: 'app settings' }[id]}`} className="btn-ghost text-[11px] py-1 px-2 min-h-6">
          {state === 'busy' ? 'REMOVING…' : 'REMOVE FROM NOSTR'}
        </button>
      )}
      <p role="status" className={`text-[11px] ${state === 'failed' ? 'text-nostr' : 'text-muted'} ${state === 'removed' || state === 'none' ? '' : 'mt-1'}`}>{said}</p>
    </div>
  );
}

/** "Keep my place on my other devices" (alpha only, `lib/now-sync-run.ts`). */
function NowSyncRow({ identity }: { identity: NostrIdentity }) {
  const { state, said, press, thisVisitOnly } = useNowSync(identity);
  const label = 'Keep my place on my other devices';
  const elsewhere = usePlaceElsewhere(identity.npub);
  if (state === 'cannot') {
    return (
      <MenuRowFrame
        id="sync-now"
        data={{ 'data-now-sync': 'cannot' }}
        glyph="⏯"
        label={label}
        value={`Not with Amber: it would open again and again while you listen.${elsewhere ? ' Your other devices have it on.' : ''}`}
        note="Default: off"
      />
    );
  }
  const on = state === 'on';
  const why = said === 'testing' ? 'Testing your signer. If it asks, approve it, and choose “always” if you can.'
    : said === 'asks' ? 'Still off: your signer asks you each time. This works only with a signer that answers by itself.'
      : said === 'no' ? 'Still off: your signer said no, did not answer, or cannot encrypt.'
        : state === 'stopped' ? 'Stopped: your signer no longer answers by itself. Turn this on to test it again.'
          : elsewhere ? 'Off here. Your other devices have it on: this works only with a signer that answers by itself. Turn this on to test yours.' : null;
  const what = 'a private note says what you are listening to and where you are in it. Only you can read it, but others can see when you listen.';
  return (
    <>
      <SwitchRow
        id="sync-now"
        data={{ 'data-now-sync': said ?? state }}
        glyph="⏯"
        label={label}
        on={on || said === 'testing'}
        onChange={press}
        text={why ?? (on ? `On: while you listen, ${what} Your other devices need this switch too.` : `Off. When it is on, ${what} Your other devices need this switch too.`)}
        visitOnly={on && thisVisitOnly}
        dflt="off"
      />
      {!on && said !== 'testing' && (
        <RemoveCopy id="now" remove={() => removeNowPlaying(identity)} after="Another device with this switch on sends a new one when you listen there." />
      )}
    </>
  );
}

/** "Sync my queue" (alpha only, `lib/queue-sync-run.ts`). */
function QueueSyncRow({ identity }: { identity: NostrIdentity }) {
  const { state, status, waiting, said, press, off, sync } = useQueueSync(identity);
  const on = state === 'on' || state === 'press';
  const what = 'your queue is one private list, the same on each device where this switch is on. Only you can read it, but others can see when it changes. An episode that you add to it in another app comes in too.';
  const text = said === 'testing' ? 'Testing your signer. If it asks, approve it, and choose “always” if you can.'
    : said === 'no' ? 'Still off: your signer said no, did not answer, or cannot encrypt.'
      : said === 'full' ? 'Still off: the storage of this device is full or blocked.'
      : state === 'stopped' ? 'Stopped: your signer no longer answers by itself. Turn this on to test it again, or press SYNC QUEUE.'
        : state === 'press' ? `On, with a button: ${what} Your signer is asked only when you press SYNC QUEUE, here or on Up Next. Nothing goes out before that.`
          : on ? `On: ${what} ${queueSyncLine(state, status, waiting) ?? ''}`
            : status.why === 'closed' ? 'Off: the list was removed from Nostr on another device. The queue on this device stays.'
              : `Off. When it is on, ${what}`;
  return (
    <>
      <SwitchRow
        id="sync-queue"
        data={{ 'data-queue-sync': said ?? state }}
        glyph="☰"
        label="Sync my queue"
        on={on || said === 'testing'}
        onChange={press}
        text={text}
        visitOnly={false}
        dflt="off"
        here="switch"
      />
      {(state === 'press' || state === 'stopped') && (
        <div className="pl-7 py-2 border-b border-bone/15">
          <span className="flex flex-wrap gap-2">
            <QueueSyncButton busy={status.busy} onPress={sync} />
            {state === 'stopped' && said !== 'testing' && (
              <button type="button" onClick={off} data-queue-sync-off className="btn-ghost text-[11px] py-1 px-2 min-h-6">TURN SYNC OFF</button>
            )}
          </span>
          <p role="status" className="text-[11px] text-muted mt-1">{queueSyncLine(state, status, waiting)}</p>
        </div>
      )}
      {state === 'off' && said !== 'testing' && (
        <RemoveCopy id="queue" remove={() => removeQueueFromNostr(identity)} before="Empties the list on Nostr. Your other devices stop syncing, and each keeps its queue." after="Your other devices stop syncing, and each keeps its queue. Turning this on again makes a new list." />
      )}
    </>
  );
}

/** "Sync my bookmarks": the clip bookmarks (alpha only, `lib/bookmark-sync-run.ts`). */
function BookmarkSyncRow({ identity }: { identity: NostrIdentity }) {
  const { state, status, said, press } = useBookmarkSync(identity);
  const label = 'Sync my bookmarks';
  const kept = useSyncExternalStore(subscribeNostrSettings, () => storage.bookmarkSync.get(identity.npub) !== null, () => false);
  // The button goes with the press, so the focus goes to the switch.
  const turnOff = () => { switchBookmarkSyncOff(identity.npub); document.querySelector<HTMLElement>('button[data-bookmark-sync]')?.focus(); };
  // One that no press can turn on still has a way off: the account's list goes back to the device.
  const wayOff = (
    <div className="pl-7 py-2 border-b border-bone/15">
      <button type="button" onClick={turnOff} data-bookmark-sync-off aria-label="Turn sync off: my bookmarks" className="btn-ghost text-[11px] py-1 px-2 min-h-6">TURN SYNC OFF</button>
      <p className="text-[11px] text-muted mt-1">The bookmarks stay on this device, for everybody who uses it.</p>
    </div>
  );
  if (state === 'cannot') {
    return (
      <>
        <MenuRowFrame id="sync-bookmarks" data={{ 'data-bookmark-sync': 'cannot' }} glyph="⚑" label={label} value="Not with Amber: it would open again and again." note="Default: off" />
        {kept && wayOff}
      </>
    );
  }
  const on = state === 'on';
  const what = 'one private list of the places you marked for a clip, the same on each device where this is on. Only you can read it, but others can see that you saved something, and when.';
  const text = said === 'testing' ? 'Testing your signer. If it asks, approve it, and choose “always” if you can.'
    : said === 'asks' ? 'Still off: your signer asks you each time. This works only with a signer that answers by itself.'
      : said === 'no' ? 'Still off: your signer said no, did not answer, or cannot encrypt.'
        : said === 'full' ? 'Still off: the storage of this device is full or blocked.'
          : state === 'stopped' ? 'Stopped: your signer no longer answers by itself. Turn this on to test it again.'
            : on ? `On: ${what} ${bookmarkSyncTrouble(status) ?? ''} Off again, they stay on this device for everybody who uses it.`
              : status.why === 'closed' ? 'Off: the list was removed from Nostr on another device. The bookmarks stay on this device, for everybody who uses it.'
                : `Off. On, it is ${what} The bookmarks on this device join it, and show only while you are signed in.`;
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
        dflt="off"
        here="switch"
      />
      {/* `kept` and off: it came on with another signer, and the account still has its own list. */}
      {(state === 'stopped' || (state === 'off' && kept)) && said !== 'testing' && wayOff}
      {state === 'off' && said !== 'testing' && (
        <RemoveCopy id="bookmarks" remove={() => removeBookmarkList(identity)} before="Empties the list on Nostr. Your other devices stop syncing, and each keeps its bookmarks." after="Your other devices stop syncing, and each keeps its bookmarks. Turning this on again sends a new list." />
      )}
    </>
  );
}

/** "Open my private lists by themselves". Its default is the signer's (`listDecryptDefault`). */
function ReadingRow({ npub }: { npub: string }) {
  const { on, set, thisVisitOnly } = useListUnlock(npub);
  const signer = storage.signer.get();
  const label = 'Open my private lists by themselves';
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
        note={noteOf('off for Amber', true)}
      />
    );
  }
  const whose = signer === 'bunker' ? 'a remote signer' : signer === 'local' ? 'the key this app keeps' : 'a browser extension';
  return (
    <SwitchRow
      id="list-unlock"
      data={{ 'data-list-unlock': 'switch' }}
      glyph="⚿"
      label={label}
      on={on}
      onChange={set}
      text={on
        ? 'On: your private favorites and mutes open when the app starts.'
        : 'Off: they stay closed until you press “load”. That press turns this on again.'}
      visitOnly={thisVisitOnly}
      here
      dflt={`${listDecryptDefault() ? 'on' : 'off'} for ${whose}`}
    />
  );
}

/** What the NWC backup is today. The wallet owns it; this row only says it. */
function nwcBackupText(npub: string): string {
  const nwc = storage.nwcBackupOwed.get(npub)
    ? 'The backup of a wallet you disconnected is still on Nostr.'
    : !hasNwc() ? 'No NWC wallet is connected on this device.'
      : storage.nwcBackup.get(npub) ? 'On: your connection, encrypted.' : 'Off.';
  return `${nwc} Opens the wallet.`;
}

interface ScreenProps {
  identity: NostrIdentity;
  onFavorites: () => void;
  onWallet: () => void;
}

export function NostrSettingsScreen(props: ScreenProps) {
  const { applied } = useSiteState();
  return (
    // The id stays "posting": the menu's screen and row were named so before.
    <div data-menu-screen="posting">
      <SiteSettingsHead identity={props.identity} />
      {/* Another device changed a setting: every control reads its value again. Not the head,
          which holds the button that a person just pressed. */}
      <Controls key={applied} {...props} />
    </div>
  );
}

function Controls({ identity, onFavorites, onWallet }: ScreenProps) {
  const { npub } = identity;
  const { shareNostr, setShareNostr, shareAs, setShareAs } = useSharePicker(identity);
  const sendTypes = NOSTR_SEND_TYPES.filter((x) => x.offered);
  const { mode, mounted } = useFavoritesMode();
  const [, bump] = useState(0);
  useWalletChange(() => bump((n) => n + 1));
  const [reset, setReset] = useState<{ n: number; said: string } | null>(null);

  /**
   * The switches only. It writes the values and starts nothing: no read, no signer, no
   * publish. What was changed here while a switch was off waits for the next load, or for
   * the next change of that kind, which reads first as always.
   */
  function resetToDefaults() {
    setShareNostr(true);
    setShareAs('self');
    const wasOff = !storage.nostrSync.on('settings', npub);
    const kept = [
      ...(STREAM_RECEIPTS_OFFERED ? [storage.streamReceipts.set(false), storage.streamSummaries.set(false)] : []),
      ...sendTypes.filter((x) => maySendToNostr(x.id, npub)).map((x) => storage.nostrSend.set(x.id, npub, false)),
      ...(['mutes', 'settings', 'spark'] as const).filter((id) => !storage.nostrSync.on(id, npub)).map((id) => storage.nostrSync.set(id, npub, true)),
    ];
    // As a press on that switch: read first, then send what changed here.
    if (SETTINGS_SITE && wasOff) siteSwitched(npub);
    if (IS_ALPHA) { stopNowSyncTest(); setNowSync(npub, false); placeChosen(npub, false); stopQueueSyncTest(); switchQueueSyncOff(npub); stopBookmarkSyncTest(); switchBookmarkSyncOff(npub); }
    storage.listUnlock.clear(npub);
    const edits = storage.muted.edits(npub);
    // With a signer that opens nothing by itself, the App settings row says what to do instead.
    const waits = (!!edits && edits.add.length + edits.remove.length > 0) || (unattendedDecryptOk() && storage.settingsWaiting.any(npub));
    setReset((r) => ({
      n: (r?.n ?? 0) + 1,
      said: `Done. ${SETTINGS_SITE ? `Settings that sync also change on your other devices.${siteSigner(npub) === 'self' ? '' : ' Press SYNC NOW to send them.'}` : 'Nothing was sent.'}${waits ? ' Changes that waited on this device go out later: the next time you open the app, or with your next change.' : ''}${kept.includes(false) ? VISIT_ONLY : ''}`,
    }));
  }

  return (
    <>
      <p className="text-[11px] text-muted">
        {SETTINGS_SITE
          ? 'Everything this app sends to Nostr in your name.'
          : 'Everything this app sends to Nostr in your name. Your choices are for this account on this device: another device still sends.'}
      </p>

      <Group title="Public posts">
        <p className="text-sm mb-1.5">Boost notes</p>
        <ShareNostrPicker
          signedIn
          share={shareNostr}
          shareAs={shareAs}
          onShareChange={setShareNostr}
          onShareAsChange={setShareAs}
          noteNoun="A public note"
        />
        <p className="text-[11px] text-muted mt-1.5">
          Default: My feed. The boost window shows the same choice. On a live stream, “My feed”
          also posts the boost in the stream&apos;s chat.
        </p>
        <StreamReceipts key={reset?.n ?? 0} recheck={`${shareNostr}:${shareAs}`} tone="nostr" />
        {/* What a SAVE on this site may also send (Chad, 2026-12-20). Only the types this
            build can send (lib/nostr-send.ts), so none on a site without them. */}
        {sendTypes.length > 0 && (
          <>
            <div className="border-t border-bone/15 mt-3">
              {sendTypes.map((x) => <NostrSendRow key={x.id} type={x} npub={npub} />)}
            </div>
            <p className="text-[11px] text-muted mt-1.5">
              The box about Nostr beside SAVE is the same switch.
            </p>
          </>
        )}
      </Group>

      <Group title="Lists your other Nostr apps share">
        <Rows>
          <OpenRow
            id="favorites"
            glyph="♡"
            label="Favorites list"
            value={!mounted ? null : mode ? FAVORITES_MODE_LABEL[mode] : 'Not chosen yet'}
            dflt="asked at your first favorite"
            onClick={onFavorites}
          />
          <MuteListRow identity={identity} />
        </Rows>
      </Group>

      <Group title="Private backups — encrypted, only you can read them">
        <Rows>
          <AppSettingsRow identity={identity} />
          {IS_ALPHA && <NowSyncRow key={`now:${npub}:${reset?.n ?? 0}`} identity={identity} />}
          {IS_ALPHA && <QueueSyncRow key={`queue:${npub}:${reset?.n ?? 0}`} identity={identity} />}
          {IS_ALPHA && CLIPS_ON && <BookmarkSyncRow key={`bookmarks:${npub}:${reset?.n ?? 0}`} identity={identity} />}
          {/* Not in the iOS app, which has no Spark wallet. */}
          {sparkAvailable() && (
            <SparkBackupSwitch key={`${npub}:${reset?.n ?? 0}`} identity={identity} place="menu" />
          )}
          <OpenRow id="nwc-backup" glyph="⚡" glyphClass="text-bolt" label="NWC backup" value={nwcBackupText(npub)} dflt="off" here="switch" onClick={onWallet} />
        </Rows>
        {/* docs/nostr.md, "What this app signs, and who asked": no second press for these. */}
        <p className="text-[11px] text-muted mt-1.5" data-posting-by-itself>
          While they are on, the lists and backups go out by themselves, a moment after a change
          you make.
        </p>
      </Group>

      <Group title="Reading">
        <Rows><ReadingRow npub={npub} /></Rows>
        <p className="text-[11px] text-muted mt-1.5">
          To show your profile, follows, relays and notes, the app reads them from Nostr. A read
          sends nothing in your name. While Mute list or App settings is off, the app does not read
          that one either.
        </p>
      </Group>

      <Group title="Only when you press it">
        <p className="text-[11px] text-muted">
          Likes, replies, reposts, follows, zaps, chat messages{CLIP_EVENTS_ON ? ', a clip you send to Nostr' : ''} and
          profile edits go out only when you press them, and are public.
        </p>
      </Group>

      <div className="border-t border-bone/15 mt-5 pt-3">
        <button type="button" onClick={resetToDefaults} data-nostr-reset className="btn-ghost text-[11px] py-1 px-2 min-h-6">
          RESET TO DEFAULTS
        </button>
        <p className="text-[11px] text-muted mt-1.5">
          Puts the boost choice and every switch on this screen back to its default. Your
          favorites list and the backups on Nostr stay as they are.
          {SETTINGS_SITE && ' What syncs goes back on your other devices too.'}
        </p>
        <p role="status" className="text-[11px] text-bone" data-nostr-reset-said>{reset?.said}</p>
      </div>
    </>
  );
}
