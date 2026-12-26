// The browser half of scripts/no-public-relays.mjs: a page script that sends every
// WebSocket to a dead port on this machine, except `next dev`'s own (`/_next/`). Give it to
// `Page.addScriptToEvaluateOnNewDocument` BEFORE the first navigation, in every e2e that
// signs a page in: no test may reach a public relay, also not with a throwaway key
// (Chad, 2026-12-19: test notes were counted as real ones).
export const LOCAL_SOCKETS = `(() => {
  const Real = window.WebSocket;
  function Local(url, protocols) {
    const u = String(url);
    const target = /^wss?:\\/\\/(localhost|127\\.0\\.0\\.1)(:\\d+)?\\/_next\\//.test(u) ? u : 'ws://127.0.0.1:9/';
    return protocols === undefined ? new Real(target) : new Real(target, protocols);
  }
  Local.prototype = Real.prototype;
  Object.assign(Local, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
  window.WebSocket = Local;
})();`;
