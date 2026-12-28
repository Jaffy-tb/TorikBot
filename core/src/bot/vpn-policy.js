// Bots per VPN, saved in settings key vpn_policy and handed to vpn.js.
// perVpn: preferred most bots on one VPN (0 = no limit). overflow: when every VPN is
// at that number, still put more bots on the least busy VPN (true) or wait (false).
// Applies to bots set to "Any available VPN"; a bot pinned to one VPN always uses it.
const db = require("../database/database");
const vpn = require("./vpn");

const KEY = "vpn_policy";
function load() {
  let saved = {};
  try { saved = JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(KEY)?.value || "{}"); } catch {}
  return vpn.setPolicy({ perVpn: saved.perVpn ?? Number(process.env.VPN_BOTS_PER_VPN || 0), overflow: saved.overflow });
}
function set(input = {}) {
  const perVpn = Number(input.perVpn);
  if (!Number.isInteger(perVpn) || perVpn < 0 || perVpn > 100) throw new Error("Bots per VPN must be a whole number from 0 (no limit) to 100.");
  const p = { perVpn, overflow: input.overflow !== false };
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(KEY, JSON.stringify(p));
  return vpn.setPolicy(p);
}
load();
module.exports = { get: vpn.getPolicy, set, load };
