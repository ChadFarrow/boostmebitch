// The app's own relay (`OWN_RELAY`, lib/beta.ts) is gone for this process: every site opens it, and
// a test that is not about it has no relay for it, so the fence would end the run. Import this right
// after `no-public-relays.mjs`, and before anything that imports nostr-tools.
import { OWN_RELAY } from '../lib/beta.ts';

const Fenced = globalThis.WebSocket;
globalThis.WebSocket = class extends Fenced {
  constructor(url, protocols) {
    super(String(url).replace(/\/+$/, '') === OWN_RELAY ? 'ws://127.0.0.1:9' : url, protocols);
  }
};
