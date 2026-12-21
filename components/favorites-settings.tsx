'use client';
import { useCallback, useMemo, useRef, useState } from 'react';
import type { Event as NostrEvent } from 'nostr-tools';
import { useApp } from '@/lib/store';
import { storage } from '@/lib/storage';
import { BRAND } from '@/lib/brand';
import {
  backupRefusal, backupSummary, favoritesBackupFilename, parseFavoritesBackup,
  serializeFavoritesBackup,
} from '@/lib/favorites-export';
import {
  auditHalves, auditSummary, favoriteIds, type PrivateOnlyEntry,
} from '@/lib/favorites-audit';
import {
  fetchFavoritesList, hydrateFavorites, localFavoriteList, publishFavoritesTags, resolvePublishRelays,
  movePrivateToPublic, storeFavoritesBaseline, WrongSignerError,
} from '@/lib/nostr';
import {
  EMPTY_PARSED, baselineOfList, checkRestore, claimsHeldHere, massRemoval, parseFavoritesList, repairsProblem,
  restoreFeedGuids, restoreTags, type ParsedList, type RestoreCheck, type RestoreFeedFact, type RestoreFinding,
  type RestoreRepair,
} from '@/lib/nostr/favorites-list';
import { getErrorMessage } from '@/lib/util';
import {
  lookupFeedGuids, resolveEpisodeByGuid, resolvePodcastByGuid,
  warmEpisodeCache, warmPodcastCache,
} from '@/lib/podcast-meta';
import { FavoritesPrivacyControl } from '@/components/favorites-privacy';
import { OpmlLibraryImport, useOpmlImport } from '@/components/favorites-opml';
import { FavoritesBusyContext, useReportFavoritesBusy } from '@/components/favorites-busy';
import { ModalShell } from '@/components/modal-shell';
import { saveFile } from '@/lib/save-file';
import { useDeviceFavorites } from '@/lib/device-favorites';
import type { Podcast } from '@/lib/types';

/**
 * "Your favorites": where the list lives, and getting a copy of it out or
 * putting one back. One window, mounted once in app/layout.tsx and opened by
 * the store's `favSettings` — from the account menu (both its forms) and from
 * /favorites' header button. docs/superpowers/specs/2026-12-08-favorites-menu-design.md.
 *
 * **Why a window and not rows in the menu, as the mockup drew it.** The menu is
 * a dropdown that closes on any press outside it, and the controls here publish
 * the shared kind:10333 event from dialogs of their own. A dialog portals to
 * `<body>`, outside the menu, so the press that lands in it would close the menu
 * and unmount the dialog mid-publish — and a refusal from the cycle is a `null`
 * the dialog shows, so nobody would see it. Here nothing that publishes is a
 * child of a menu, the player or a page.
 *
 * **It cannot be closed BY ACCIDENT while something in it works**
 * (`FavoritesBusyContext`, components/favorites-busy.ts): no Escape, backdrop
 * or back. The × stays live, as `<ModalShell>` says every × must: a signer that
 * never answers would otherwise leave no way out but a reload. A press on it
 * mid-publish is deliberate; the publish runs on in lib/nostr, and only the
 * sentence that would report it is lost — as on the page these tools came
 * from, which had no lock at all.
 *
 * Everything below the window is MOVED, not rewritten, from components/
 * favorites-page.tsx (PR 4): the reasoning in each comment still holds, with
 * "this page" now meaning this window.
 */
export function FavoritesSettingsHost() {
  const open = useApp((s) => s.favSettings);
  const setOpen = useApp((s) => s.setFavSettings);
  if (!open) return null;
  return <FavoritesSettings onClose={() => setOpen(false)} />;
}

/**
 * The count the account menu shows beside All favorites, and /favorites shows
 * as `N saved`: shows and albums, episodes and tracks, and the playlists saved
 * on this device only. ONE expression, so the menu and the page cannot disagree.
 */
export function useFavoritesTotal(): number {
  const identity = useApp((s) => s.identity);
  const shows = useApp((s) => Object.keys(s.favorites).length);
  const items = useApp((s) => Object.keys(s.favoriteEpisodes).length);
  const device = Object.keys(useDeviceFavorites(identity?.npub ?? null)).length;
  return shows + items + device;
}

/** Is `pubkey` still the signed-in account? Asked after an await in a tool that
 *  publishes, before it writes anything local. */
function stillSignedInAs(pubkey: string): boolean {
  return useApp.getState().identity?.pubkey === pubkey;
}

function FavoritesSettings({ onClose }: { onClose: () => void }) {
  const identity = useApp((s) => s.identity);
  // Its own importer, held HERE for the reason the page held one: the result
  // panel must survive what the import changes under it (`useOpmlImport`).
  const opml = useOpmlImport();
  const [working, setWorking] = useState<ReadonlySet<string>>(() => new Set());
  const report = useCallback((key: string, on: boolean) => {
    setWorking((prev) => {
      if (prev.has(key) === on) return prev;
      const next = new Set(prev);
      if (on) next.add(key); else next.delete(key);
      return next;
    });
  }, []);
  const busy = working.size > 0 || opml.busy;

  return (
    <ModalShell
      onClose={onClose}
      label="Your favorites"
      dismissable={!busy}
      closeButton
      className="w-full max-w-lg p-5"
    >
      <FavoritesBusyContext.Provider value={report}>
        {/* `data-busy`: the lock is state, not DOM, so e2e:accountmenu reads it
            here before it presses Escape. */}
        <div data-fav-settings="" data-busy={busy ? '' : undefined} className="flex flex-col gap-5">
          <h2 className="font-display text-xl pr-8">Your favorites</h2>
          {/* Signed out there is no event, no key and no signer: favorites are
              on this device only, and OPML is the one thing here for them. */}
          {/* No `mounted` gate here: the window only ever renders after a
              press, never on the server. The mode control gates itself. */}
          {identity && (
            <>
              <section aria-labelledby="fav-settings-who" data-fav-settings-section="privacy">
                <h3 id="fav-settings-who" className="text-[11px] uppercase tracking-widest text-muted mb-1.5">
                  Who can see them
                </h3>
                <FavoritesPrivacyControl />
              </section>
              <section aria-labelledby="fav-settings-backup" data-fav-settings-section="backup">
                <h3 id="fav-settings-backup" className="text-[11px] uppercase tracking-widest text-muted mb-1.5">
                  Backup and restore
                </h3>
                <div className="flex flex-wrap items-start gap-2">
                  {/* Keyed by account: the extension's focus check can switch
                      the store from A straight to B with this window open, and
                      a restore plan or a private-half finding read for A must
                      not stay on screen to be pressed as B (e2e:restorecheck §6). */}
                  <RelayTools key={identity.pubkey} />
                </div>
              </section>
            </>
          )}
          <section aria-labelledby="fav-settings-opml" data-fav-settings-section="opml">
            <h3 id="fav-settings-opml" className="text-[11px] uppercase tracking-widest text-muted mb-1.5">
              OPML
            </h3>
            <OpmlLibraryImport importer={opml} />
          </section>
        </div>
      </FavoritesBusyContext.Provider>
    </ModalShell>
  );
}

/**
 * The three controls that ask the RELAYS something, on one row.
 *
 * They are siblings rather than one widget because they answer different
 * questions and cost different things: `⇩ BACKUP` writes a file from a plain
 * read, `⌕ CHECK PRIVATE FAVORITES` spends a signer prompt to open the
 * encrypted half and, where there is something to repair, repairs it, and
 * `⇧ RESTORE FROM BACKUP` puts a file back. Sharing a row is what says they
 * are about the same subject — the list as stored, not the list as painted.
 *
 * **The private-half controls were deleted on 2026-09-03 as clutter and
 * restored the same night, and the reason is the strongest argument they
 * have.** Within hours the reference account reached the both-halves state
 * again — 451 public `i` tags beside 38,320 characters of ciphertext — on a
 * fresh device whose baseline claimed nothing, which is the copy-instead-of-
 * move route this file's own comments describe. With them gone there was no
 * way to see that had happened and no way to undo it: the ordinary Public sync
 * only empties `content` for entries the baseline CLAIMS, and nothing else
 * writes that claim. A restore cannot substitute, because
 * `parseFavoritesBackup` verifies the signature and so refuses a hand-made
 * file. **Do not delete them again without a replacement for both halves of
 * that job — seeing the state, and clearing it.**
 *
 * <PrivateFavoritesTool> is that replacement and it keeps both halves. What
 * changed is WHEN it is on screen: it hides itself for an account the app has
 * positively observed to have no encrypted half, which is the answer to the
 * clutter complaint that does not cost anybody the repair.
 */
function RelayTools() {
  const identity = useApp((s) => s.identity);
  // Signed out there is no event, no key that signed one, and no signer.
  if (!identity) return null;
  // A FRAGMENT, not a wrapper. These sit in the window's "Backup and restore"
  // flex row (they were <FavoritesPrivacyControl>'s `trailing`, beside the
  // privacy menu, until PR 4), so a container of their own would make the
  // three of them one item that wraps as a block instead of three controls that
  // wrap individually. Each tool is
  // still its own column span, because each renders its refusal or result
  // sentence directly under its own button.
  return (
    <>
      <DownloadFavorites />
      <PrivateFavoritesTool />
      <RestoreBackup />
    </>
  );
}

/** One state for four causes — see `FavoritesRead.privateUnreadable`. */
const SIGNER_REFUSED =
  'Your signer did not open the encrypted half. If it opened a moment ago it most likely '
  + 'timed out — bring your signer to the front, unlock it, and press this again. If it never '
  + 'opens, the half was written in a cipher this signer cannot read: the app carries it '
  + 'untouched and never shows it, and switching to Private stays refused, because writing a '
  + 'new encrypted half would destroy this one.';

/** What `check()` found, painted before the titles arrive. */
interface Finding {
  audit: ReturnType<typeof auditHalves>;
  /** The decrypted half, kept so the repair needs no second read. */
  privateList: ParsedList;
  lines: string[];
}

/**
 * See the encrypted half, and clear it — ONE control, ONE read, ONE prompt.
 *
 * **Why it is a control rather than something the page just knows.** A list
 * can hold entries in the plaintext tags and in the encrypted `content` at
 * once, and from every other screen in this app that state is invisible: the
 * public half renders, the private half is carried byte for byte, and nothing
 * counts either. See `lib/favorites-audit.ts`.
 *
 * **The decrypt is `'user-initiated'`, and that word is the whole reason this
 * is a button.** Everything stored encrypted-to-self is otherwise read on page
 * load, before the user touches anything, which is why `decryptPrivate`
 * defaults to false and why `purpose` is a required argument. An external
 * signer renders the plaintext on its approval sheet, so a decrypt nobody
 * asked for puts a list of somebody's private favorites on screen uninvited.
 * The purpose is passed straight through from this click and never hardcoded
 * further down — hardcoding it one level up is how `fetchEncryptedMnemonic`
 * silently overrode every caller.
 *
 * **A refusal to decrypt is a real answer, not an error.** Not every signer
 * implements NIP-44, and the half may be another app's, written in a cipher
 * this one cannot open. That state is what makes a switch to Private
 * impossible (`planFavoritesPublish` refuses on `private-unreadable`), so it is
 * reported as the finding it is rather than as a failure.
 *
 * **It used to be two buttons and that is what made it unusable.** Looking
 * cost one signer prompt, acting cost a second one over the same bytes, and
 * the success message sent the user back for a third to confirm. Three
 * approval sheets, two panels of numbers that did not use the same words, and
 * no statement anywhere of what to do about it. The read is now done once and
 * the action is offered from the finding it produced. Building the plan from
 * that earlier read is no less safe: `movePrivateToPublic` re-reads before it
 * publishes, and an entry another app adds in between is simply not claimed by
 * the baseline, so it is carried rather than deleted — the correct direction
 * to fail in.
 *
 * **It is hidden unless it is needed.** `favoritesPrivateHalf` is read off
 * `content` being non-empty during ordinary hydration, at no cost — see the
 * store field. 'none' hides this; 'present' shows it; 'unknown' shows it only
 * while `favoritesSync` is 'degraded', because a read that never answered is
 * not evidence of an empty half and must not hide the one control that repairs
 * one. `engaged` then pins it open for the rest of the session, or a merge
 * that empties the half would unmount the message saying so.
 *
 * **The repair is refused in Private mode, where it would do the opposite of
 * its label.** `syncFavorites` in mode 'private' puts everything the store
 * holds INTO the encrypted half, so "move them into my public list" would have
 * emptied the public tags instead. The mode switch is the right instrument
 * there, and this says so rather than offering the button.
 *
 * **The merge itself is three steps and the order is the whole safety
 * argument.**
 *
 *  1. ADOPT the private-only entries into the local store first. They are
 *     about to stop existing in the half that holds them, and the public merge
 *     publishes what the STORE holds — so an entry not adopted before the sync
 *     is deleted rather than moved. Their `medium` hint comes along, because
 *     for an entry Podcast Index cannot resolve it is the only description
 *     that will ever exist.
 *  2. CLAIM the private half in the baseline, from the read we just verified.
 *     This is the promise the merge is waiting for: the removal is gated on
 *     `baselineHalf(baseline, 'private')`, and a device that never published
 *     the private half claims nothing in it, so without this the ciphertext
 *     rides forward on every publish forever. Found on a real account at 284
 *     entries in both halves at once. The guard is right to be there — a
 *     baseline is a promise that these entries are ours to delete — and what
 *     was missing was the evidence, which the decrypt above produces.
 *  3. SYNC, with the answer "Public" for the entries the confirmation counted
 *     and no other (`movePrivateToPublic`). Nothing bespoke publishes here: the
 *     cycle sees a store holding everything and a private baseline claiming the
 *     half. A private favorite that is on this device only was not counted, so
 *     the cycle publishes nothing and the window says why.
 *
 * **What it deliberately cannot reach.** `baselineOfList` claims GROUPS only,
 * so a loose node in the private half — an identifier kind outside our table,
 * or an item that appeared before any feed group — is never claimed and
 * therefore never dropped. If another writer's entry is in there in a shape
 * this app does not model, it survives this repair. That is the correct
 * direction to fail in.
 *
 * **A refusal is an outcome, not a throw.** `movePrivateToPublic` answers it
 * without recording anything on a degraded read, a wholesale-delete guard, an
 * unreadable private half, or a publish that reached no relay. `await` looks
 * like success and a `try/catch` catches nothing, so the return value is
 * tested — telling someone their list was merged when it was not is the one
 * error they cannot check without another round trip. The success sentence is
 * DERIVED from `note.event.content` for the same reason: "the encrypted half
 * is empty" is a claim about bytes we just published, and the published event
 * is right there to be read rather than assumed.
 */
function PrivateFavoritesTool() {
  const identity = useApp((s) => s.identity);
  const addFavorite = useApp((s) => s.addFavorite);
  const addFavoriteEpisode = useApp((s) => s.addFavoriteEpisode);
  const setFavoritesPrivateHalf = useApp((s) => s.setFavoritesPrivateHalf);
  const privateHalf = useApp((s) => s.favoritesPrivateHalf);
  const sync = useApp((s) => s.favoritesSync);
  const [engaged, setEngaged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [finding, setFinding] = useState<Finding | null>(null);
  const [named, setNamed] = useState<NamedEntry[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  // The repair publishes (`movePrivateToPublic`): the window stays open until it answers.
  useReportFavoritesBusy('private-half', busy);

  const needed = privateHalf === 'present' || sync === 'degraded';
  if (!identity || (!needed && !engaged)) return null;

  const mode = storage.favPrivacy.get(identity.npub) ?? undefined;

  async function check() {
    if (!identity) return;
    setEngaged(true);
    setBusy(true);
    setFinding(null);
    setNamed(null);
    setProblem(null);
    setConfirming(false);
    setDone(null);
    try {
      const read = await fetchFavoritesList(identity.pubkey, resolvePublishRelays(identity), {
        decryptPrivate: true,
        purpose: 'user-initiated',
      });
      // Same rule the backup runs on: a read that could not be trusted says
      // nothing about what is stored, and a confident "no private half" over a
      // failed query is the worst answer available here — it is the one that
      // would send someone into a mode switch.
      if (!read.trustworthy) {
        setProblem('The relays could not be read just now — try again in a moment.');
        return;
      }
      if (!read.exists) {
        setProblem('No favorites list is stored on the relays for this account.');
        return;
      }
      if (read.privateUnreadable) {
        // TWO answers in one sentence, because `privateUnreadable` is one state
        // for four causes and only one of them is permanent. A signer that goes
        // away does not reject — it HANGS, and `withDecryptTimeout` lands the
        // hang in this same branch — so the common case is a retry, and copy
        // that reads as a verdict sends the user to look for a problem with
        // their list instead of opening their signer.
        setProblem(SIGNER_REFUSED);
        return;
      }
      const privateList = read.privateList ?? EMPTY_PARSED;
      const { favorites } = useApp.getState();
      const audit = auditHalves(read.list, privateList, (feed) => !!favorites[feed] && !favorites[feed].carried);
      // The counts paint first and the titles fill in after: `nameEntries`
      // fans out to Podcast Index, and a panel that waits for it reads as a
      // button that did nothing for several seconds.
      setFinding({ audit, privateList, lines: auditSummary(audit, mode) });
      // A free observation from a trustworthy read: keep the row's visibility
      // honest without waiting for the next page load.
      setFavoritesPrivateHalf(read.content !== '' ? 'present' : 'none');
      setNamed(await nameEntries(audit.privateOnlyEntries));
    } catch (e) {
      setProblem(getErrorMessage(e, 'The read failed.'));
    } finally {
      setBusy(false);
    }
  }

  async function merge(f: Finding) {
    if (!identity) return;
    setBusy(true);
    setProblem(null);
    try {
      // 1. Adopt, BEFORE the baseline claim — see the note above.
      //    What is held already keeps its row. This device keeps one episode per
      //    item guid, so the same guid of another show stays encrypted. A row
      //    that names no show takes it from the list: published without it, the
      //    episode could not be opened from the list by any app.
      const now = Date.now();
      const held = useApp.getState();
      for (const e of f.audit.privateOnlyEntries) {
        const episode = e.kind === 'item' ? held.favoriteEpisodes[e.guid] : undefined;
        const row = e.kind === 'feed' ? held.favorites[e.guid] : episode?.feedGuid ? episode : undefined;
        if (row && !row.carried) continue;
        if (e.kind === 'feed') {
          addFavorite({ id: 0, podcastGuid: e.guid, medium: e.medium, addedAt: now });
        } else if (e.parentFeedGuid) {
          addFavoriteEpisode({
            itemGuid: e.guid, feedGuid: e.parentFeedGuid, medium: e.medium, addedAt: now,
          });
        }
      }
      // 2. Claim the half we just read. The public claims are left exactly as
      //    they were: this promise is about the private half only, and
      //    rewriting the public one would disown entries this device published.
      //    Only what is held here: a claim on anything else reads as a removal.
      const priv = baselineOfList(f.privateList);
      const existing = storage.favBaseline.get(identity.npub);
      storeFavoritesBaseline(identity.npub, claimsHeldHere({
        ...existing, privateFeeds: priv.feeds, privateItems: priv.items,
      }, localFavoriteList(), existing));
      // 3. One cycle, as the answer Public for what the confirmation named. A
      //    private favorite that is only on this device is not in that count.
      const out = await movePrivateToPublic(identity, f.audit.privateClaims);
      // The × stays live (see the window), so the account can change or sign
      // out while the cycle runs. What follows describes THIS account's list:
      // written into another account's store, it would be false there.
      if (!stillSignedInAs(identity.pubkey)) return;
      if (out.kind !== 'published') {
        setProblem(out.kind === 'refused' && out.reason === 'private-missing'
          ? 'Nothing was published. This device also holds a private favorite that is not in this '
            + 'list. Close this window and answer the notice about it first, then try again.'
          : 'The merge was not published — the app refused the cycle rather than write over '
            + 'something it could not verify. Nothing on the relays changed. Try again in a moment.');
        return;
      }
      // What we actually published, never what we meant to publish.
      const emptied = out.note.event.content === '';
      setFavoritesPrivateHalf(emptied ? 'none' : 'present');
      setFinding(null);
      setNamed(null);
      setConfirming(false);
      setDone(emptied
        ? 'Done. Your favorites are in the public tags only, and the encrypted half is now '
          + 'empty. Take a fresh ⇩ BACKUP.'
        : 'Published, but the encrypted half is not empty — part of it belongs to another app '
          + 'and this device cannot claim it. Your own entries are in the public list now. '
          + 'Take a fresh ⇩ BACKUP.');
    } catch (e) {
      setProblem(getErrorMessage(e, 'The merge failed.'));
    } finally {
      setBusy(false);
    }
  }

  // Nothing in the encrypted half means nothing to repair, so the panel states
  // the finding and offers no action. `mode === 'private'` means the entries
  // are exactly where the user asked them to be.
  const repairable = !!finding && finding.audit.privateCount > 0 && mode !== 'private';

  return (
    <span className="flex flex-col items-start gap-1">
      <button
        type="button"
        onClick={check}
        disabled={busy}
        className="btn-mini disabled:opacity-50"
        title="Open the encrypted half of your list and count what is in it. Nothing is published until you confirm."
      >
        {busy && !finding ? 'opening…' : '⌕ check private favorites'}
      </button>

      {problem && !confirming && <span className="text-[11px] text-bone max-w-prose">{problem}</span>}
      {done && <span className="text-[11px] text-muted max-w-prose">{done}</span>}

      {finding && (
        <span className="card p-3 flex flex-col gap-2 items-start max-w-prose">
          {finding.lines.map((l) => (
            <span key={l} className="text-[11px] text-muted">{l}</span>
          ))}

          {named && named.length > 0 && (
            <ul className="text-[11px] text-muted flex flex-col gap-0.5">
              {named.map((e) => (
                <li key={e.id} className="flex flex-col">
                  <span className={e.title ? 'text-bone' : undefined}>
                    {e.title ?? 'Podcast Index does not know this track'}
                  </span>
                  {e.kind === 'item' && (
                    <span>
                      {e.parentTitle
                        ? `from ${e.parentTitle}`
                        : e.parentFeedGuid
                          ? `from feed ${e.parentFeedGuid}`
                          : 'no parent feed recorded — unopenable in any app'}
                    </span>
                  )}
                  {/* The identifier always, even when a title resolved: it is
                      what the entry IS, and it is the only thing that can be
                      matched against a raw event or handed to another app. */}
                  <span className="font-mono break-all opacity-70">{e.id}</span>
                </li>
              ))}
            </ul>
          )}

          {finding.audit.privateCount > 0 && mode === 'private' && (
            <span className="text-[11px] text-muted">
              Your favorites are set to Private, so this is where they belong. To bring them
              into the public list, press PUBLIC above — that moves them in one update.
            </span>
          )}

          {repairable && !confirming && (
            <button
              type="button"
              className="btn text-xs"
              disabled={busy}
              onClick={() => setConfirming(true)}
            >
              move them into my public list
            </button>
          )}

          {repairable && confirming && (
            <span className="flex flex-col gap-2 items-start">
              <span className="text-[11px] text-bone">
                This will publish {finding.audit.publicCount + finding.audit.privateOnly}{' '}
                favorites as public tags and empty the encrypted half.
              </span>
              <span className="text-[11px] text-muted">
                {finding.audit.privateOnly > 0
                  ? `${finding.audit.privateOnly} of them ${finding.audit.privateOnly === 1 ? 'exists' : 'exist'} only in the encrypted half today and will be adopted first, so nothing is lost. `
                  : 'Every entry in the encrypted half is already public, so nothing new is published. '}
                The {finding.audit.inBoth} already in both halves
                {finding.audit.inBoth === 1 ? ' stays where it is' : ' stay where they are'}, in
                the clear.
              </span>
              {/* Named rather than implied: this is the irreversible half of the
                  operation, and "take a backup" is only useful advice before it. */}
              <span className="text-[11px] text-muted">
                Take a ⇩ BACKUP first if you have not. Emptying the encrypted half cannot be
                undone from inside this app.
              </span>
              <span className="flex gap-2">
                <button
                  type="button"
                  className="btn text-xs"
                  disabled={busy}
                  onClick={() => merge(finding)}
                >
                  {busy ? 'moving…' : 'move'}
                </button>
                <button
                  type="button"
                  className="btn-ghost text-xs"
                  disabled={busy}
                  onClick={() => setConfirming(false)}
                >
                  cancel
                </button>
              </span>
              {/* Beside the press it answers: above, a long list puts it out of view. */}
              {problem && <span role="alert" className="text-[11px] text-bone">{problem}</span>}
            </span>
          )}

          <button
            type="button"
            className="btn-ghost text-xs"
            disabled={busy}
            onClick={() => { setFinding(null); setNamed(null); setConfirming(false); }}
          >
            close
          </button>
        </span>
      )}
    </span>
  );
}

/**
 * Put a `⇩ BACKUP` file back on the relays. The most destructive control here.
 *
 * **It republishes the CONTENT of the backup, not the backup event.** A
 * replaceable event is superseded by `created_at`, so re-sending the original
 * signed bytes would be ignored by every relay already holding something newer
 * — which is exactly the case a restore is for. So this signs a NEW event
 * carrying the backup's `tags` and `content` verbatim. The signature in the
 * file is therefore not what lands; it is what proves the file is genuine
 * before we agree to publish it.
 *
 * **Every check in `parseFavoritesBackup` is a refusal to publish something
 * the user did not sign** — a verified signature, this account's pubkey, and
 * kind 10333. An edited file fails, which is correct: the value of a backup is
 * that it IS the event, and an edited one is a new list wearing an old
 * signature.
 *
 * **It refuses on a read it cannot trust, and that is not the usual reason.**
 * Elsewhere the danger of a bad read is writing over data we could not see.
 * Here the write happens regardless — the user asked for it — so the read is
 * what makes the CONFIRMATION honest. Without it the panel cannot say what is
 * being replaced, and "restore" with no statement of the cost is the one thing
 * this control must never be.
 *
 * **Afterwards the device is reset to a fresh-device state on purpose.** The
 * store and the baseline are cleared before `hydrateFavorites` runs, and the
 * ordering is the whole correctness argument: leave the OLD favorites in the
 * store and the next cycle reads them as local additions and republishes them,
 * silently undoing the restore; leave the OLD baseline and it claims ids the
 * restored list does not have, so the next cycle publishes their removal. An
 * empty store beside an empty baseline is the one combination that means
 * "adopt what the relay holds", which is precisely what we want and is the
 * path a new browser already takes. `favCleared` is cleared too, or the
 * wholesale-delete guard reads the empty store as a deliberate clear-all.
 *
 * **A signature proves who wrote the file, not that it is right**, so the panel
 * checks the public half first (`checkRestore`) and offers each repair as a box
 * (`restoreTags`). Nothing ticked publishes the file byte for byte; nothing
 * publishes at all before RESTORE. See docs/ui.md, "The restore check".
 */
function RestoreBackup() {
  const identity = useApp((s) => s.identity);
  const setFavorites = useApp((s) => s.setFavorites);
  const setFavoriteEpisodes = useApp((s) => s.setFavoriteEpisodes);
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState<RestorePlan | null>(null);
  const [check, setCheck] = useState<RestoreCheckState | null>(null);
  const [repair, setRepair] = useState<RestoreRepair>(DEFAULT_REPAIR);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'no'; text: string } | null>(null);
  // Which file the check in flight belongs to. A second file chosen while the
  // first is still being checked must not receive the first one's findings.
  const checkFor = useRef(0);
  // RESTORE publishes: the window stays open until it answers.
  useReportFavoritesBusy('restore', busy);

  // What RESTORE publishes, recomputed as the boxes change, so the numbers on
  // screen are always the numbers of the list that would land.
  const outTags = useMemo(
    () => (plan && check?.result ? restoreTags(plan.event.tags, check.result, repair) : plan?.event.tags ?? []),
    [plan, check, repair],
  );
  const outIds = useMemo(() => favoriteIds(parseFavoritesList(outTags)), [outTags]);
  const removed = useMemo(() => {
    if (!plan) return 0;
    const out = new Set(outIds);
    return plan.currentIds.filter((id) => !out.has(id)).length;
  }, [plan, outIds]);

  if (!identity) return null;

  async function runCheck(tags: string[][]) {
    const token = ++checkFor.current;
    setCheck({ result: null, stopped: false, titles: {} });
    // `lookupFeedGuids` answers a failure as "stopped" rather than throwing, but
    // RESTORE is held while this runs, so anything else that throws must still
    // end it: as the findings the tags alone give, every feed "not checked".
    const { answers, stopped } = await lookupFeedGuids(restoreFeedGuids(tags))
      .catch(() => ({ answers: {} as Record<string, Podcast | null>, stopped: true }));
    if (token !== checkFor.current) return;
    const feeds: Record<string, RestoreFeedFact | null> = {};
    const titles: Record<string, string> = {};
    for (const [guid, podcast] of Object.entries(answers)) {
      feeds[guid] = podcast ? { medium: podcast.medium } : null;
      if (podcast?.title) titles[guid] = podcast.title;
    }
    setCheck({ result: checkRestore(tags, feeds), stopped, titles });
  }

  async function chosen(file: File | undefined) {
    if (!identity || !file) return;
    setBusy(true);
    setPlan(null);
    setCheck(null);
    setRepair(DEFAULT_REPAIR);
    setMsg(null);
    checkFor.current += 1;
    try {
      const parsed = parseFavoritesBackup(await file.text(), identity.pubkey);
      if (!parsed.ok) {
        setMsg({ tone: 'no', text: `Not restored — ${parsed.error}.` });
        return;
      }
      // The confirmation has to name what is being REPLACED, so the current
      // state is read before anything is offered. A degraded read means the
      // panel would have to guess, and a restore panel that guesses is worse
      // than no restore.
      const read = await fetchFavoritesList(identity.pubkey, resolvePublishRelays(identity));
      if (!read.trustworthy) {
        setMsg({
          tone: 'no',
          text: 'The relays could not be read, so this cannot say what the restore would replace. '
            + 'Nothing was changed — try again in a moment.',
        });
        return;
      }
      const currentIds = read.exists ? favoriteIds(read.list) : [];
      setPlan({
        event: parsed.event,
        backupCount: favoriteIds(parseFavoritesList(parsed.event.tags)).length,
        backupHasPrivate: parsed.event.content.length > 0,
        currentIds,
        currentExists: read.exists,
        currentAt: read.updatedAt,
      });
      void runCheck(parsed.event.tags);
    } catch (e) {
      setMsg({ tone: 'no', text: getErrorMessage(e, 'That file could not be read.') });
    } finally {
      setBusy(false);
      // Always: without it, choosing the same file twice fires no change event.
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  async function apply(p: RestorePlan, tags: string[][], count: number, fixed: boolean) {
    if (!identity) return;
    setBusy(true);
    setMsg(null);
    try {
      // `publishFavoritesTags` asserts the publish reached a relay, so a
      // resolved promise here is not the empty claim `publishSignedEvent`
      // would have made. The encrypted half rides through untouched either way.
      // `currentAt`: the restored list must be NEWER than the one it replaces,
      // or a slow clock publishes a restore the relays discard.
      // The owner is the backup's verified author (`parseFavoritesBackup`
      // matched it to the account that chose the file), never the account
      // signed in at the press: after a switch those differ, and "signed in"
      // as owner let B's signature through on A's list.
      if (!stillSignedInAs(p.event.pubkey)) {
        setMsg({ tone: 'no', text: 'The signed-in account changed, so nothing was restored.' });
        return;
      }
      await publishFavoritesTags(tags, p.event.content, resolvePublishRelays(identity), p.currentAt, p.event.pubkey);
      // The × stays live (see the window), so the user can sign out and in as
      // someone else while the publish runs. The steps below empty the STORE
      // and hydrate this account into it: after a switch that store is the
      // other account's, and its cached list was emptied (e2e:restorecheck §4
      // measured it, `[A3]` to `[]`). Stop here instead. The restore is on the
      // relays; this account's next load reads it as it reads any other app's
      // write.
      if (!stillSignedInAs(p.event.pubkey)) return;
      // Fresh-device state, in this order. See the note above.
      storage.favBaseline.set(identity.npub, { feeds: [], items: [] });
      storage.favCleared.set(identity.npub, false);
      setFavorites({});
      setFavoriteEpisodes({});
      await hydrateFavorites(identity, 'user-initiated');
      setPlan(null);
      setCheck(null);
      setMsg({
        tone: 'ok',
        text: `Restored ${count} favorites from the backup${fixed ? ', with the repairs you chose' : ''}. `
          + 'The list on screen is what the relays now hold.',
      });
    } catch (e) {
      // The signer changed accounts by itself (an extension or a remote
      // signer can). Nothing went out, so the relay advice below does not
      // apply: say what to change instead.
      if (e instanceof WrongSignerError) {
        setMsg({
          tone: 'no',
          text: 'Your signer answered with another account\'s key, so nothing was published. '
            + 'Switch your signer back to this account, then try again.',
        });
        return;
      }
      setMsg({
        tone: 'no',
        text: `${getErrorMessage(e, 'The restore failed.')} `
          + 'If it reached no relay, nothing changed; reload and check before trying again.',
      });
    } finally {
      setBusy(false);
    }
  }

  const checking = !!check && !check.result;
  const fixed = !!check?.result && check.result.findings.some((f) => repairsProblem(repair, f.problem));
  const currentCount = plan?.currentIds.length ?? 0;
  // #600's rule, on the list that would land: more than half of what the
  // relays hold, and at least three. Then the button itself says the number.
  const mass = !!plan?.currentExists && massRemoval({ removed, total: currentCount });

  return (
    <span className="flex flex-col items-start gap-1">
      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        data-restore-input
        onChange={(e) => chosen(e.target.files?.[0])}
      />
      <button
        type="button"
        onClick={() => fileRef.current?.click()}
        disabled={busy}
        className="btn-mini disabled:opacity-50"
        title="Publish a backup file back to the relays, replacing the list stored there."
      >
        {busy && !plan ? 'reading file…' : '⇧ restore from backup'}
      </button>
      {plan && (
        <span className="card p-3 flex flex-col gap-2 items-start max-w-prose" data-restore-panel>
          <span className="text-[11px] text-bone">
            Replace the list on the relays with this backup?
          </span>
          <span className="text-[11px] text-muted">
            The backup holds {plan.backupCount} favorites, saved{' '}
            {new Date(plan.event.created_at * 1000).toLocaleString()}
            {plan.backupHasPrivate ? ', with an encrypted half' : ''}.{' '}
            {plan.currentExists
              ? `The relays currently hold ${currentCount}, last written ${new Date(plan.currentAt * 1000).toLocaleString()}.`
              : 'The relays currently hold no list for this account.'}
          </span>
          {/* The number that decides it, stated as a loss rather than a diff:
              "replaces 287 with 284" is arithmetic a person has to do under
              pressure, and getting it wrong costs entries. It is the SET
              difference, so a backup of the same size that holds other
              favorites still says what goes. */}
          {plan.currentExists && removed > 0 && (
            <span className="text-[11px] text-bone" data-restore-removed={removed}>
              {removed} of the {currentCount} favorites on the relays are not in this backup.
              The restore removes them, and anything added since the backup was taken.
            </span>
          )}
          <RestoreFindings
            plan={plan}
            check={check}
            repair={repair}
            setRepair={setRepair}
            onRetry={() => runCheck(plan.event.tags)}
            disabled={busy}
          />
          <span className="text-[11px] text-muted">
            This replaces the whole event, including for every other app that reads your
            favorites. It cannot be undone except by restoring another backup.
          </span>
          <span className="flex gap-2 flex-wrap">
            <button
              type="button"
              className="btn text-xs"
              disabled={busy || checking}
              data-restore-apply
              onClick={() => apply(plan, outTags, outIds.length, fixed)}
            >
              {busy ? 'restoring…' : checking ? 'checking…'
                : `${fixed ? 'restore with repairs' : 'restore'}${mass ? ` — removes ${removed}` : ''}`}
            </button>
            <button
              type="button"
              className="btn-ghost text-xs"
              disabled={busy}
              onClick={() => { checkFor.current += 1; setPlan(null); setCheck(null); }}
            >
              cancel
            </button>
          </span>
        </span>
      )}
      {msg && (
        <span className={`text-[11px] max-w-prose ${msg.tone === 'ok' ? 'text-muted' : 'text-bone'}`}>
          {msg.text}
        </span>
      )}
    </span>
  );
}

interface RestorePlan {
  event: NostrEvent;
  backupCount: number;
  backupHasPrivate: boolean;
  /** Favorites on the relays now, by id — the removal is a set difference. */
  currentIds: string[];
  currentExists: boolean;
  currentAt: number;
}

/** `result` is null while Podcast Index is being asked. */
interface RestoreCheckState {
  result: RestoreCheck | null;
  /** Asking stopped early, so `notChecked` is "could not ask", not "no feed". */
  stopped: boolean;
  /** Feed titles by guid, from the same answers, to name the rows. */
  titles: Record<string, string>;
}

/**
 * The repairs a restore starts with. The two that lose nothing are on; the one
 * that drops rows is off, because a row this app cannot read may be another
 * app's, and dropping it is the user's call to make with the box.
 */
const DEFAULT_REPAIR: RestoreRepair = { medium: true, duplicates: true, unreadable: false };

const sumEntries = (fs: RestoreFinding[]) => fs.reduce((n, f) => n + f.entries, 0);

/**
 * Up to three feeds a set of findings comes from, named the way the library
 * names them: the title Podcast Index gave, else the start of the guid.
 */
function exampleFeeds(fs: RestoreFinding[], titles: Record<string, string>): string {
  const counts = new Map<string, number>();
  for (const f of fs) if (f.feedGuid) counts.set(f.feedGuid, (counts.get(f.feedGuid) ?? 0) + f.entries);
  const names = [...counts.entries()].slice(0, 3).map(([guid, n]) =>
    `${titles[guid] ?? `feed ${guid.slice(0, 8)}…`}${n > 1 ? ` ×${n}` : ''}`);
  return names.join(' · ') + (counts.size > 3 ? ` · and ${counts.size - 3} more` : '');
}

/**
 * The restore check, on screen: what is wrong with the backup, and a box for
 * each repair. It publishes nothing — RESTORE does, with the boxes as they are.
 */
function RestoreFindings({
  plan, check, repair, setRepair, onRetry, disabled,
}: {
  plan: RestorePlan;
  check: RestoreCheckState | null;
  repair: RestoreRepair;
  setRepair: (r: RestoreRepair) => void;
  onRetry: () => void;
  disabled: boolean;
}) {
  if (!check) return null;
  if (!check.result) {
    return <span className="text-[11px] text-muted" data-restore-checking>Checking the backup with Podcast Index…</span>;
  }
  const { findings, notChecked } = check.result;
  const of = (...ps: RestoreFinding['problem'][]) => findings.filter((f) => ps.includes(f.problem));
  const medium = of('no-medium', 'wrong-medium');
  const noMedium = of('no-medium');
  const wrong = of('wrong-medium');
  const dupes = of('duplicate');
  const broken = of('unreadable', 'no-parent');
  const unknown = of('unknown-feed');
  const unreadable = of('unreadable');
  const orphans = of('no-parent');
  const n = sumEntries;
  // The most common "filed as X, feed says Y" pair, so the line names the
  // actual mistake rather than "a different medium".
  const pairs = new Map<string, number>();
  for (const f of wrong) {
    const k = `${f.medium} → ${f.feedMedium}`;
    pairs.set(k, (pairs.get(k) ?? 0) + f.entries);
  }
  const topPair = [...pairs.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const clean = !medium.length && !dupes.length && !broken.length && !unknown.length && !notChecked;

  const box = (key: keyof RestoreRepair, label: string, detail: string | null, attr: string) => (
    <label className="flex items-start gap-2 min-h-[24px] cursor-pointer" {...{ [attr]: '' }}>
      <input
        type="checkbox"
        className="mt-1 h-4 w-4 shrink-0 accent-bolt"
        checked={repair[key]}
        disabled={disabled}
        onChange={(e) => setRepair({ ...repair, [key]: e.target.checked })}
      />
      <span className="flex flex-col">
        <span className="text-[11px] text-bone">{label}</span>
        {detail && <span className="text-[11px] text-muted">{detail}</span>}
      </span>
    </label>
  );

  return (
    <span className="flex flex-col gap-1.5 items-start border-l-2 border-line pl-2" data-restore-findings>
      <span className="text-[11px] text-bone">
        {clean ? 'Checked: no problems found in the backup.' : 'The check found:'}
      </span>
      {medium.length > 0 && box(
        'medium',
        `Set the medium on ${n(medium)} ${n(medium) === 1 ? 'favorite' : 'favorites'} from what the feed declares`,
        [
          noMedium.length
            ? `${n(noMedium)} ${n(noMedium) === 1 ? 'has none, so it shows' : 'have none, so they show'} under “medium unknown”.`
            : null,
          wrong.length ? `${n(wrong)} ${n(wrong) === 1 ? 'carries' : 'carry'} another one (${topPair}).` : null,
          exampleFeeds(medium, check.titles),
        ].filter(Boolean).join(' '),
        'data-restore-fix-medium',
      )}
      {dupes.length > 0 && box(
        'duplicates',
        `Remove ${n(dupes)} duplicate ${n(dupes) === 1 ? 'row' : 'rows'}`,
        'The first copy of each stays.',
        'data-restore-fix-duplicates',
      )}
      {broken.length > 0 && box(
        'unreadable',
        `Remove ${n(broken)} ${n(broken) === 1 ? 'row' : 'rows'} no app can open`,
        [
          unreadable.length
            ? `${n(unreadable)} ${n(unreadable) === 1 ? 'names a feed id' : 'name feed ids'} this format cannot read.`
            : null,
          orphans.length
            ? `${n(orphans)} ${n(orphans) === 1 ? 'names no feed, so nothing can look it up' : 'name no feed, so nothing can look them up'}.`
            : null,
        ].filter(Boolean).join(' '),
        'data-restore-fix-unreadable',
      )}
      {unknown.length > 0 && (
        <span className="text-[11px] text-muted" data-restore-unknown>
          {n(unknown) === 1
            ? '1 favorite is from a feed Podcast Index does not know. It is kept as it is.'
            : `${n(unknown)} favorites are from feeds Podcast Index does not know. They are kept as they are.`}{' '}
          {exampleFeeds(unknown, check.titles)}
        </span>
      )}
      {notChecked > 0 && (
        <span className="text-[11px] text-muted" data-restore-notchecked>
          {notChecked} {notChecked === 1 ? 'favorite was' : 'favorites were'} not checked: Podcast Index did
          not answer.{' '}
          <button type="button" className="btn-inline" disabled={disabled} onClick={onRetry}>check again</button>
        </span>
      )}
      {plan.backupHasPrivate && (
        <span className="text-[11px] text-muted">
          The encrypted half is not checked. It is restored exactly as saved.
        </span>
      )}
    </span>
  );
}

interface NamedEntry extends PrivateOnlyEntry {
  /** Null when Podcast Index has no answer, which is not a failure. */
  title: string | null;
  /**
   * The album or show this item sits under, resolved from `parentFeedGuid`.
   *
   * Worth its own lookup because it answers a different question and answers
   * it more often. "Which track is this" fails whenever Podcast Index has not
   * indexed the item — the normal case for a music track — while "which album
   * is it from" only needs the FEED, which PI is far more likely to hold. On
   * the account this was built for, 224 of 228 item favorites resolve to no
   * title at all, so without this a private-only entry is a bare guid and the
   * user has no way to recognise their own favorite.
   *
   * It cannot tell you a track was favorited from a PLAYLIST: a `musicL`
   * container is never recorded as an item's parent (`containerIsParent`),
   * because the playlist is not the track's publisher. The album is the truth
   * the wire keeps.
   */
  parentTitle: string | null;
}

/**
 * Put a title on each private-only entry, where Podcast Index has one.
 *
 * **Capped, and the cap is not cosmetic.** This fans out one resolve per
 * entry, and the number of entries is whatever another writer put in the
 * encrypted half — an unbounded list against our own per-IP limiter, which a
 * real favorites hydration already runs close to. `NAME_LIMIT` bounds it; the
 * summary above already states the true count, so nothing is hidden by
 * stopping.
 *
 * **Batch door first, then resolve**, per the rule `<Podroll>` learned: the
 * warm fills the same memory the per-entry resolvers read, so the second pass
 * usually issues no requests at all — while still keeping what a batch cannot
 * do, which is answer for a guid the warm could not ask about.
 *
 * **A failure returns the entries unnamed rather than nothing.** The
 * identifier is the answer; the title is a convenience, and an entry Podcast
 * Index has never indexed is exactly the kind most likely to be sitting
 * forgotten in a private half.
 */
const NAME_LIMIT = 25;

async function nameEntries(entries: PrivateOnlyEntry[]): Promise<NamedEntry[]> {
  const slice = entries.slice(0, NAME_LIMIT);
  const feeds = slice.filter((e) => e.kind === 'feed');
  const items = slice.filter((e) => e.kind === 'item' && e.parentFeedGuid);
  // The parents go through the SAME batch door as the feed favorites — one
  // request for both sets, deduped by the warm itself.
  const feedGuids = [
    ...feeds.map((e) => e.guid),
    ...items.map((e) => e.parentFeedGuid!),
  ];
  try {
    await Promise.all([
      feedGuids.length ? warmPodcastCache(feedGuids) : Promise.resolve(),
      items.length
        ? warmEpisodeCache(items.map((e) => ({ feedGuid: e.parentFeedGuid!, itemGuid: e.guid })))
        : Promise.resolve(),
    ]);
  } catch {
    // A warm is an accelerator; the per-entry pass below stands on its own.
  }
  return Promise.all(slice.map(async (e): Promise<NamedEntry> => {
    try {
      if (e.kind === 'feed') {
        const p = await resolvePodcastByGuid(e.guid);
        return { ...e, title: p?.title ?? null, parentTitle: null };
      }
      if (!e.parentFeedGuid) return { ...e, title: null, parentTitle: null };
      // Both lookups, and the parent is not a fallback for the item — it is a
      // second fact. An item PI has never indexed still has a parent it may
      // know perfectly well, which is what turns a bare guid into something
      // the user can recognise.
      const [ep, parent] = await Promise.all([
        resolveEpisodeByGuid(e.parentFeedGuid, e.guid),
        resolvePodcastByGuid(e.parentFeedGuid),
      ]);
      return { ...e, title: ep?.title ?? null, parentTitle: parent?.title ?? null };
    } catch {
      return { ...e, title: null, parentTitle: null };
    }
  }));
}

/**
 * Save the kind:10333 event to a file, exactly as the relays hold it.
 *
 * Module-private: one consumer, and the pure half — the refusal rule, the
 * serializer, the filename — is `lib/favorites-export.ts`. This half owns the
 * relay read, the Blob and the `<a download>`.
 *
 * **It re-reads the relays; it does not serialize the store.** The store is a
 * merged, resolved, device-local view — the very thing a backup must not be,
 * because it cannot be published back. `fetchFavoritesList` is the same reader
 * the sync cycle uses, filter and `dTag: ''` intake expectation included, so
 * this cannot drift into accepting an event the sync path would reject.
 *
 * **A read it cannot trust produces NO file.** The two failures are not
 * symmetric: no file sends the user back tomorrow, while a file holding an
 * older event than the relays now have looks identical to a good one and
 * replaces the newer list the moment it is restored. `backupRefusal` owns that
 * decision and the reason is rendered, never swallowed.
 *
 * **It never decrypts.** A private half rides into the file as the ciphertext
 * the relay served, which is both what a backup needs and what keeps a signer
 * prompt — and the user's plaintext favorites on disk — out of a control
 * nobody asked that of. `backupSummary` says so on screen, because a private
 * list looks empty in a raw event.
 */
function DownloadFavorites() {
  const identity = useApp((s) => s.identity);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'no'; text: string } | null>(null);

  // Signed out there is no event and no key to have signed one.
  if (!identity) return null;

  async function download() {
    if (!identity) return;
    setBusy(true);
    setMsg(null);
    try {
      const read = await fetchFavoritesList(identity.pubkey, resolvePublishRelays(identity));
      const refusal = backupRefusal({
        trustworthy: read.trustworthy,
        exists: read.exists,
        mode: storage.favPrivacy.get(identity.npub),
      });
      if (refusal || !read.event) {
        setMsg({ tone: 'no', text: refusal ?? 'no event came back from the relays' });
        return;
      }
      saveFile(
        new Blob([serializeFavoritesBackup(read.event)], { type: 'application/json' }),
        favoritesBackupFilename(read.event, BRAND.domain),
      );
      // The COUNT, not the tag total: an `i` tag is a favorite or a
      // placement group, and `⇧ RESTORE FROM BACKUP` reads it the same way.
      const count = favoriteIds(parseFavoritesList(read.event.tags)).length;
      setMsg({ tone: 'ok', text: backupSummary(read.event, count) });
    } catch (e) {
      setMsg({ tone: 'no', text: getErrorMessage(e, 'the relay read failed') });
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="flex flex-col items-start gap-1">
      <button
        type="button"
        onClick={download}
        disabled={busy}
        className="btn-mini disabled:opacity-50"
        title="Save the Nostr event holding your favorites, exactly as the relays store it."
      >
        {busy ? 'reading relays…' : '⇩ backup'}
      </button>
      {msg && (
        <span className={`text-[11px] ${msg.tone === 'ok' ? 'text-muted' : 'text-bone'}`}>
          {msg.tone === 'ok' ? msg.text : `no backup written — ${msg.text}`}
        </span>
      )}
    </span>
  );
}
