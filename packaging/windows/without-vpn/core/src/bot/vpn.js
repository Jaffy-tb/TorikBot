// The Windows and Linux programs have no VPN feature (it needs Docker), so this takes the place of vpn.js:
// no VPNs exist. Bots connect directly or through a SOCKS5 proxy (proxies.js).
const none = () => null, refuse = () => { throw new Error("This version of TorikBot has no VPN feature."); };
module.exports = { FEATURE: false, KIND: "VPN", AUTO: "auto", PROXY_PORT: 0, VPN_DIR: "", list: () => [], find: none, pick: none, full: () => false,
  setPolicy: p => p, getPolicy: () => ({ perVpn: 0, overflow: true }), use: none, users: () => [], markFailed: none, cooling: () => false,
  markDown: none, markUp: none, downUntil: () => 0, stuckSeconds: () => 45, tunnel: refuse, connector: refuse, resolveServer: refuse,
  waiting: none, missing: () => "This bot is set to use a VPN, and this version of TorikBot has none. Pick a proxy or None on the Bots page.",
  exitIp: async () => ({ ip: null, error: "No VPN feature" }), _failures: new Map(), _inUse: new Map(), _down: new Map() };
