// Zap receipts (kind:9735) and the one person each of them may name. One list for
// `check:zapreceipt` (the rule) and `e2e:zappayee` (the card and the payment).
//
// THE SERVER IS THE TRAP. Its key signs every receipt here, and it has a profile with a
// Lightning address, as a real one may (Alby's and Fountain's have). A reader that takes the
// receipt's own `pubkey` for the person therefore finds an address, and pays it.
//
// The one-time key of the anonymous zap has a profile with an address too. A real one has
// none; here it has one, so that only the `anon` tag can stop the ZAP.
// The keys are made for the run.

import './no-public-relays.mjs';
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import * as nip19 from 'nostr-tools/nip19';

const START = Math.floor(Date.now() / 1000) - 7200;

/** `domain` is the host of every Lightning address: `<name>@<name>.<domain>`. */
export function zapSenderForms(domain = 'ln.e2e.invalid') {
  let n = 0;
  const sign = (who, kind, content, tags) => finalizeEvent({ kind, content, tags, created_at: START + (n += 5) }, who.sk);
  const person = (name, display_name, address = true) => {
    const sk = generateSecretKey();
    const pk = getPublicKey(sk);
    const lud16 = address ? `${name}@${name}.${domain}` : undefined;
    const who = { sk, pk, npub: nip19.npubEncode(pk), name: display_name, lud16, host: `${name}.${domain}` };
    return { ...who, profile: sign(who, 0, JSON.stringify({ name, display_name, lud16 }), []) };
  };
  const server = person('server', 'Lightning Server');
  const sender = person('sender', 'Zap Sender');
  const poor = person('poor', 'No Address', false);
  const once = person('once', 'One Time Key');
  const artist = person('artist', 'The Artist');
  const viewer = person('viewer', 'The Viewer');

  const request = (from, extra = []) => sign(from, 9734, 'nice show', [
    ['relays', 'wss://relay.example'], ['amount', '900000'], ['p', artist.pk], ...extra,
  ]);
  const receipt = (description, { by = server, to = artist, P = sender } = {}) => sign(by, 9735, '', [
    ['p', to.pk], ['P', P.pk], ['amount', '900000'],
    ...(description === undefined ? [] : [['description', typeof description === 'string' ? description : JSON.stringify(description)]]),
  ]);

  // `person`: whom the card names, or null for nobody. `zap`: whether it offers ⚡ zap.
  const forms = [
    { id: 'normal', label: 'a normal receipt', receipt: receipt(request(sender)), person: sender, zap: true },
    { id: 'poor', label: 'a sender with no Lightning address', receipt: receipt(request(poor), { P: poor }), person: poor, zap: false },
    { id: 'anon', label: 'an anonymous zap (`anon` tag, one-time key)', receipt: receipt(request(once, [['anon', '']]), { P: once }), person: null, zap: false },
    { id: 'anon-bare', label: 'an anonymous zap, the tag with no value', receipt: receipt(request(once, [['anon']]), { P: once }), person: null, zap: false },
    { id: 'private', label: 'a private zap (`anon` with sealed text)', receipt: receipt(request(once, [['anon', 'pzap1sealed_iv1sealed']]), { P: once }), person: null, zap: false },
    { id: 'false', label: 'a false description: the sender\'s name on a request that another key signed', receipt: receipt({ ...request(once), pubkey: sender.pk }), person: null, zap: false },
    { id: 'edited', label: 'a false description: words that the sender did not sign', receipt: receipt({ ...request(sender), content: 'pay me back' }), person: null, zap: false },
    { id: 'unsigned', label: 'a false description: no signature', receipt: receipt({ ...request(sender), sig: undefined }), person: null, zap: false },
    { id: 'other-payee', label: 'a real request, shown as a payment to somebody else', receipt: receipt(request(sender), { to: viewer }), person: null, zap: false },
    { id: 'broken', label: 'a broken description', receipt: receipt('{"kind":9734,'), person: null, zap: false },
    { id: 'none', label: 'no description', receipt: receipt(undefined), person: null, zap: false },
    // A site or a server that signs both halves: the request is valid, and its key is the
    // receipt's. It may stand for a payer it does not name, so nobody is paid.
    { id: 'self', label: 'one key signed the request and the receipt', receipt: receipt(request(server), { P: server }), person: server, zap: false },
  ];
  return { forms, server, sender, poor, once, artist, viewer, sign, person, people: [server, sender, poor, once, artist, viewer] };
}
