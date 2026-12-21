'use client';
import { useState } from 'react';
import { saveMutes, useApp } from '@/lib/store';
import { storage } from '@/lib/storage';
import { hydrateMutes } from '@/lib/nostr';

// "We are not applying your private mutes" made visible.
//
// A kind:10000 carries two lists: public `p` tags, and an encrypted JSON tag
// array in `event.content`. When this app cannot open that second half it keeps
// the ciphertext verbatim and publishes nothing derived from it, which is the
// right behaviour — a blind republish would destroy private mutes set in Damus
// or Amethyst, on someone else's device, with no undo.
//
// It was also completely silent, and silent is expensive here for the reason
// CLAUDE.md gives: a withheld private half renders as a SHORTER LIST and
// nothing else. There is no error state to notice, no gap on screen, no console
// line the user will ever read. Someone muted twelve accounts in Damus, opens
// this app, sees four of them muted, and has no way to learn that the other
// eight exist — the accounts they muted are simply back in their feed.
// `docs/signers.md` has listed this as the missing piece for a while.
//
// THE TWO REASONS ARE DIFFERENT SENTENCES BECAUSE THE USER'S NEXT MOVE IS
// DIFFERENT, which is the same argument <FavoritesSyncNotice> makes for its own
// split:
//
//  - 'withheld' — we chose not to ask. Nothing is broken. A signer that lives
//    outside the browser (Amber, or a bunker on the user's own phone like
//    Clave) gets no unattended decrypt on a cold start, because that puts an
//    approval sheet in front of someone who has just opened an app. The control
//    spends that prompt on purpose, and it will work.
//  - 'private-unreadable' — we asked and it did not open. Worth retrying, and
//    it may mean this signer does not implement the cipher the list is written
//    in. Reading it as the first case would promise a fix that isn't coming.
//
//  - 'unread' — no relay answered, so the list was not read at all. Nothing is
//    published over it, and the app reads again by itself; the button is for
//    somebody who does not want to wait. It spends no prompt.
//
// AND A BLOCK THAT IS NOT SAVED (`mutesUnsaved`). It filters here at once, so without
// a line nothing tells that person that their other devices never heard of it.
//
// The two private lines render ONLY when a private half actually exists — `reportPrivateHalf`
// gates on `unreadablePrivateContent`, so an account with no private mutes, or
// one whose private mutes opened fine, never sees this. A permanent banner for
// everyone signed in with Amber would be noise, and noise is how a notice stops
// being read.
//
// Signed out is excluded for the same reason the favorites notice excludes it:
// there is no key, nothing is in flight, and there is no relay copy to fail at.

// The second line is for a signer that cannot encrypt (`saveMuteList`): a private
// mute then stays on this device and filters here, and nowhere else. No button: no
// press here can change what the signer supports.
const KEPT_HERE = 'This signer can’t keep a mute private on Nostr, so your private mutes stay on this device.';

const UNSAVED = {
  read: 'Your last block or unblock is not saved to Nostr yet: the relays didn’t answer. It works on this device.',
  signer: 'Your last block or unblock is not saved to Nostr yet: your signer isn’t connected. It works on this device.',
  save: 'Your last block or unblock is not saved to Nostr: your signer or the relays didn’t accept it. It works on this device.',
  shut: 'Your last block or unblock is not saved to Nostr yet: your private mute list isn’t open. It works on this device.',
};

const LINE = 'text-[11px] text-nostr/80 border border-nostr/30 bg-nostr/5 px-2 py-1.5 mb-2';

function Line({ text, label, busy, onPress }: { text: string; label: string; busy: boolean; onPress: () => void }) {
  return (
    <div role="status" className={`${LINE} flex items-center justify-between gap-2`}>
      <span>{text}</span>
      <button
        type="button"
        onClick={onPress}
        disabled={busy}
        className="underline underline-offset-2 hover:text-nostr disabled:opacity-40 flex-shrink-0 py-1 min-h-6 min-w-6"
      >
        {label}
      </button>
    </div>
  );
}

export function MutesSyncNotice() {
  const identity = useApp((s) => s.identity);
  const degraded = useApp((s) => s.mutesSync === 'degraded');
  const reason = useApp((s) => s.mutesSyncReason);
  const busy = useApp((s) => s.mutesLoading);
  const setBusy = useApp((s) => s.setMutesLoading);
  const keptHere = useApp((s) => !!s.identity && s.mutesKeptHere === s.identity.pubkey);
  const unsaved = useApp((s) => (s.identity && s.mutesUnsaved?.pubkey === s.identity.pubkey ? s.mutesUnsaved : null));
  // The save that a press started. It ends when the store says something new: gone, or
  // a fresh `mutesUnsaved`, also for the same reason.
  const [retried, setRetried] = useState<object | null>(null);

  if (!identity) return null;
  const withheld = reason === 'withheld';
  const unread = reason === 'unread';
  // Its line says all that the private lines below would, and has their button.
  const shut = unsaved?.why === 'shut';

  /** `open`: with the private half, which can ask the signer. */
  async function load(open: boolean) {
    setBusy(true);
    try {
      // 'user-initiated' is the whole point of the button: it is the one thing
      // that spends a signer prompt on a signer we deliberately do not ask
      // unprompted. A success flips `mutesSync` and unmounts this from under
      // us; `hydrateMutes` owns both the store and the cache, so there is
      // nothing to repaint here afterwards.
      // On the two private lines this button has exactly one meaning — "open my
      // private mute list" — so the consent is unconditional there. On 'unread' it
      // is a plain relay retry, and grants nothing. Written before the await for
      // the same reason: a success unmounts this component.
      if (open) storage.listUnlock.set(identity!.npub, true);
      await hydrateMutes(identity!, open ? 'user-initiated' : 'unattended');
    } catch {
      // hydrateMutes already reported the state; the notice simply stays up.
    } finally {
      setBusy(false);
    }
  }

  // 'idle' is the pre-hydration and signed-out state, never a failure.
  return (
    <>
      {keptHere && <div role="status" className={LINE} data-mutes-kept-here>{KEPT_HERE}</div>}
      {unsaved && (
        <Line
          text={UNSAVED[unsaved.why]}
          label={shut ? (busy ? 'loading…' : 'load') : retried === unsaved ? 'saving…' : 'retry'}
          busy={shut ? busy : retried === unsaved}
          onPress={shut ? () => void load(true) : () => { setRetried(unsaved); saveMutes(identity, 0); }}
        />
      )}
      {degraded && (unread || !shut) && (
        <Line
          text={unread
            ? 'Your mute list couldn’t be loaded from Nostr — showing the mutes saved on this device.'
            : withheld
              ? 'Your private mute list wasn’t opened on load — showing the mutes saved on this device.'
              : '⚠ Your signer couldn’t open your private mute list — showing the mutes saved on this device.'}
          label={busy ? 'loading…' : withheld ? 'load' : 'retry'}
          busy={busy}
          onPress={() => void load(!unread)}
        />
      )}
    </>
  );
}
