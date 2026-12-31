// Page script, as text: a stand-in for the Spark SDK's one entry point, for an e2e that must open
// a wallet and must not reach Spark's mainnet. The webpack chunk that holds the SDK is patched as
// webpack takes it, so the app's own code (lib/v4v/spark.ts) runs whole. The wallet is empty and
// pays nothing. Each open adds one to `window.__sparkOpened` and logs `[e2e] spark opened`. With
// `window.__sparkHold` set, an open waits until the test calls `window.__sparkGo()`. With
// `e2e:hold2` in localStorage every open after the first one of a load waits like that, and with
// `e2e:hold1` the first one too. Each cleanup adds one to `window.__sparkCleaned`; with
// `e2e:slowclose` it never ends.
//
// It finds the SDK by `static async initialize` in a PRODUCTION chunk (`npm run build`), so a test
// that uses it checks that a wallet did open: on a dev server the real SDK would run.
export const SPARK_STAND_IN = `
  // about:blank has no storage: a read throws there.
  if (location.protocol.startsWith('http') && localStorage.getItem('e2e:hold2')) Object.defineProperty(window, '__sparkHold', { get: () => (window.__sparkOpened ?? 0) >= 1 });
  else if (location.protocol.startsWith('http') && localStorage.getItem('e2e:hold1')) window.__sparkHold = true;
  const list = []; let real = list.push.bind(list);
  const none = async () => {};
  const wallet = { getBalance: async () => ({ balance: 0n, satsBalance: { available: 0n } }), on: () => {}, off: () => {}, cleanup: async () => { window.__sparkCleaned = (window.__sparkCleaned ?? 0) + 1; if (localStorage.getItem('e2e:slowclose')) await new Promise(() => {}); }, cleanupConnections: none,
    payLightningInvoice: async () => { window.__paid = (window.__paid ?? 0) + 1; throw new Error('e2e: pays nothing'); }, createLightningInvoice: async () => { throw new Error('e2e: no invoice'); } };
  const patch = (mods) => { for (const id of Object.keys(mods ?? {})) {
    const was = mods[id];
    if (was.__e2e || !/static async initialize/.test(Function.prototype.toString.call(was))) continue;
    mods[id] = function (m, e, r) {
      was.call(this, m, e, r);
      for (const k of Object.keys(e)) { let c; try { c = e[k]; } catch { continue; }
        if (typeof c === 'function' && c.initialize) c.initialize = async () => { if (window.__sparkHold) await new Promise((go) => { window.__sparkGo = go; }); window.__sparkOpened = (window.__sparkOpened ?? 0) + 1; console.debug('[e2e] spark opened'); return { wallet }; }; }
    };
    mods[id].__e2e = true;
  } };
  Object.defineProperty(list, 'push', { configurable: true, get: () => { const r = real; return (chunk) => { patch(chunk[1]); return r(chunk); }; }, set: (v) => { real = v; } });
  window.webpackChunk_N_E = list;
`;
