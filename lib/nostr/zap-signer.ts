import { fetchProfile } from './profile';
import type { ProfileMetadata } from './profile-metadata';
import { zapSignerFromPayDocument } from './zap-request';
import { decodeLnurl } from '../v4v/lnurl-bech32';
import { readCappedJson } from '../capped-body';

/** The pay document of a profile's Lightning address, or null when it names none. */
function payDocumentUrl(profile: ProfileMetadata | null): string | null {
  const [name, domain, more] = (profile?.lud16 ?? '').trim().split('@');
  if (name && domain && more === undefined) return `https://${domain}/.well-known/lnurlp/${name}`;
  try {
    return profile?.lud06 ? decodeLnurl(profile.lud06) : null;
  } catch {
    return null;
  }
}

/** One question per account and tab: the answer changes only with the provider. */
const asked = new Map<string, Promise<string | null>>();
const MAX_ASKED = 200;

/**
 * The key that signs `pubkey`'s zap receipts now, or null when it could not be
 * read (no Lightning address, a server that does not answer or takes no zaps).
 *
 * ANYBODY CAN PUBLISH A kind:9735. NIP-57 lets a reader tell a real one by this:
 * the payee's Lightning server names the key it signs with in its pay document.
 * So a sum of zaps counts the receipts of this key, and null means "no sum",
 * never "every receipt is fine".
 *
 * THROUGH OUR PROXY, never a direct read (`lnurlFetch` tries direct first, for a
 * payment the person asked for). The page's subject chooses the address, and a
 * direct read would send every visitor's IP address to that host.
 */
export function fetchZapSigner(pubkey: string, relays?: string[]): Promise<string | null> {
  const known = asked.get(pubkey);
  if (known) return known;
  const answer = (async () => {
    const url = payDocumentUrl(await fetchProfile(pubkey, relays));
    if (!url) return null;
    const res = await fetch('/api/lnurl', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });
    if (!res.ok) return null;
    const env = (await readCappedJson(res, 1024 * 1024)) as { status?: unknown; text?: unknown } | null;
    return env?.status === 200 && typeof env.text === 'string' ? zapSignerFromPayDocument(env.text) : null;
  })().catch(() => null).then((signer) => {
    if (signer === null) asked.delete(pubkey); // not an answer: the next question goes out again
    return signer;
  });
  if (asked.size >= MAX_ASKED) asked.clear();
  asked.set(pubkey, answer);
  return answer;
}
