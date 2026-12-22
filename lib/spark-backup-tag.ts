'use client';

// The press half of the Spark backup's "retired" tag (#736): run the restamp,
// log its outcome, and leave a note in the wallet window when the mark did
// not land. The rule is in lib/nostr/spark-backup-state.ts; the read, sign and
// write are `restampSparkBackup` in lib/nostr/wallet-backup.ts.
//
// Three presses call this, and nothing else may: Disconnect (`retired`), a
// connected Spark replaced with another wallet (`retired`), and Restore from
// Nostr of a retired backup (`!retired`, after the wallet opened). Sign-out,
// a failed signer restore and the sign-in's takedown also stop the wallet, and
// none of them is the user turning it off, so none of them tags the backup.
//
// Callers do not wait for it: on a phone signer the signature is a prompt, and
// the wallet that replaced this one, or the screen after Disconnect, must not
// wait on it.

import { restampSparkBackup, type SparkRestampOutcome } from './nostr';
import type { NostrIdentity } from './nostr/auth';
import { storage } from './storage';
import { useApp } from './store';

export async function markSparkBackup(
  identity: NostrIdentity,
  retired: boolean,
): Promise<SparkRestampOutcome | 'failed'> {
  let outcome: SparkRestampOutcome | 'failed';
  try {
    outcome = await restampSparkBackup(identity, retired);
  } catch {
    outcome = 'failed';
  }
  // The outcome word only: never the event, its content or the error object.
  console.info(`[spark] backup ${retired ? 'retired' : 'reopened'} tag: ${outcome}`);

  const { sparkTagNote, setSparkTagNote } = useApp.getState();
  const clear = () => { if (sparkTagNote?.npub === identity.npub) setSparkTagNote(null); };
  const say = () => setSparkTagNote({ npub: identity.npub, kind: retired ? 'retire' : 'reopen' });
  switch (outcome) {
    case 'stamped':
    case 'same':
    // No backup at all: nothing on Nostr can open a wallet, so nothing to say.
    case 'absent':
      clear();
      break;
    // The backup changed since this wallet opened here. That is usually
    // another wallet — but NIP-44 ciphertext is random, so THIS seed backed up
    // again (a re-paste, another app) has a new id and a new fingerprint too,
    // and `not-ours` cannot tell the two apart. On a retire, say that the
    // backup was left unmarked, which is true either way. On a reopen, the
    // backup this wallet opened from has been replaced, so there is nothing
    // of its own to report.
    case 'not-ours':
      if (retired) say(); else clear();
      break;
    // "Spark wallet backup" is off here, so nothing was read or written. Said while this
    // device knows of a backup: that one still says what it said.
    case 'off':
      if (storage.sparkBackup.get(identity.npub)) say(); else clear();
      break;
    // A later press overtook this one; that press speaks for itself.
    case 'stale':
      break;
    // The backup may still say the opposite of what the user just did.
    default:
      say();
  }
  return outcome;
}
