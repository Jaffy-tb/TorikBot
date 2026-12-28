// The Minecraft server every bot connects to, saved in the database (settings key
// mc_server) and set on Settings → General. MC_HOST / MC_PORT in .env are only copied in
// once, when nothing is saved. A change applies to each bot the next time it connects.
// Loaded on first use, so code that only connects bots (and its tests) needs no database.
const db = () => require("../database/database");
const settings = require("../config/settings");

const KEY = "mc_server";
function saved() {
  try { return JSON.parse(db().prepare("SELECT value FROM settings WHERE key=?").get(KEY)?.value || "null"); } catch { return null; }
}
function get() {
  const s = saved();
  return { host: s?.host || settings.host, port: Number(s?.port) || settings.port, custom: !!s?.host };
}
// input: { host, port }
function set(input = {}) {
  const host = String(input.host ?? "").trim().toLowerCase();
  if (!host) throw new Error("Enter the server address.");
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(host) || host.length > 253) throw new Error("Enter a server address like play.example.org or an IP address, without http:// or a port.");
  const port = input.port === "" || input.port == null ? 25565 : Number(input.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("The port must be a number from 1 to 65535 (usually 25565).");
  db().prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(KEY, JSON.stringify({ host, port }));
  return get();
}
function importEnv() {
  if (saved()?.host || !settings.host) return false;
  set({ host: settings.host, port: settings.port });
  return true;
}
module.exports = { get, set, importEnv };
