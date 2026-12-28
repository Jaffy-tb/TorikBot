// The player "come" walks to first. Saved in the database (settings key bot_owner) and set
// on Settings → General. BOT_OWNER in .env is only copied in once, when nothing is saved.
const db = () => require("../database/database");
const settings = require("../config/settings");
const KEY = "bot_owner";
const row = () => db().prepare("SELECT value FROM settings WHERE key=?").get(KEY);
const get = () => row()?.value || "";
function set(name) {
  const v = String(name ?? "").trim();
  if (v && !/^[\w.*-]{1,32}$/.test(v)) throw new Error("Enter one Minecraft player name, or leave it empty.");
  db().prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(KEY, v);
  return v;
}
// An empty saved value counts as saved: clearing the owner must not bring the .env one back.
function importEnv() {
  if (row() || !settings.owner) return false;
  set(settings.owner);
  return true;
}
module.exports = { get, set, importEnv, saved: () => !!row() };
