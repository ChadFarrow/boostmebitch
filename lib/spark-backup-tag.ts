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
  switch (outcome) {
    case 'stamped':
    case 'same':
    // No backup, or the backup is another wallet's: there is nothing of THIS
    // wallet's on Nostr to mark, so there is nothing to warn about either.
    case 'absent':
    case 'not-ours':
      if (sparkTagNote?.npub === identity.npub) setSparkTagNote(null);
      break;
    // A later press overtook this one; that press speaks for itself.
    case 'stale':
      break;
    // The backup may still say the opposite of what the user just did.
    default:
      setSparkTagNote({ npub: identity.npub, kind: retired ? 'retire' : 'reopen' });
  }
  return outcome;
}
