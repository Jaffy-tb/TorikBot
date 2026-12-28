// Personal values live in the database, not in .env. On start, anything still in .env that
// isn't saved yet is copied over. leftovers() names the .env lines that are safe to delete.
// Names only: values never reach the log or the dashboard.
const settings = require("../config/settings");
const serverAddress = require("../bot/server-address");
const owner = require("../bot/owner");

function run({ log }) {
  const copy = (name, fn) => {
    try { if (fn()) log("info", `${name} copied from .env into TorikBot's saved settings`); }
    catch (e) { log("warn", `${name} in .env was not copied: ${e.message}`); }
  };
  copy("MC_HOST / MC_PORT", serverAddress.importEnv);
  copy("BOT_OWNER", owner.importEnv);
}
function leftovers({ auth, botCount }) {
  const out = [], env = process.env;
  if (serverAddress.get().custom) for (const n of ["MC_HOST", "MC_PORT"]) if (env[n]) out.push(n);
  if (botCount) for (const n of ["MC_USERNAME", "MC_AUTH"]) if (env[n]) out.push(n);
  if (env.BOT_OWNER && owner.saved()) out.push("BOT_OWNER");
  if (env.DASHBOARD_PASSWORD && auth.enabled) out.push("DASHBOARD_PASSWORD");
  if (env.SESSION_SECRET) out.push("SESSION_SECRET");   // never read by any version since the split
  return out;
}
module.exports = { run, leftovers };
