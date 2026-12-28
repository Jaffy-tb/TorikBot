// The Windows version has no VPN feature: see core/src/bot/vpn.js.
const refuse = () => { throw new Error("This version of TorikBot has no VPN feature."); };
module.exports = { hasCredentials: () => false, setCredentials: refuse, clearCredentials: refuse, locations: async () => refuse(), summarise: refuse,
  folderState: () => ({ dir: "", mounted: false, writable: false, autoApply: null, lastApply: null, pendingSince: null }), profiles: () => [], addWindscribe: async () => refuse(), remove: refuse, requestApply: refuse };
