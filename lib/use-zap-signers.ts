import { useEffect, useState } from 'react';
import { fetchZapSigner } from './nostr/zap-signer';

/** The waits before a second and a third try, on a page that stays open. */
const RETRY_MS = [15_000, 90_000];

/**
 * The key that signs the zap receipts of each payee (`fetchZapSigner`). Every
 * payee is in the map from the start, with null until its key is known, so
 * `zapConfirmed` can tell "not a payee here" from "cannot say".
 */
export function useZapSigners(payees: readonly string[], relays?: string[]): ReadonlyMap<string, string | null> {
  const key = payees.join();
  const blank = () => new Map<string, string | null>(key ? key.split(',').map((p) => [p, null]) : []);
  const [state, setState] = useState(() => ({ key, signers: blank() }));
  useEffect(() => {
    let gone = false;
    const timers: ReturnType<typeof setTimeout>[] = [];
    setState({ key, signers: blank() });
    const ask = async (pubkey: string, tries: number) => {
      const signer = await fetchZapSigner(pubkey, relays);
      if (gone) return;
      if (signer) setState((s) => (s.key === key ? { key, signers: new Map(s.signers).set(pubkey, signer) } : s));
      else if (tries < RETRY_MS.length) timers.push(setTimeout(() => void ask(pubkey, tries + 1), RETRY_MS[tries]));
    };
    for (const pubkey of blank().keys()) void ask(pubkey, 0);
    return () => { gone = true; timers.forEach(clearTimeout); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return state.key === key ? state.signers : blank();
}
