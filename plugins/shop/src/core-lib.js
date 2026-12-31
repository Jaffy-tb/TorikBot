// Helpers several plugins share live once in core, core/src/shared. Core puts them on
// globalThis.TorikBotLib before plugins load; the tests find core next to plugins/.
const path = require("path");
const NEEDS = "this plugin needs TorikBot core rc.123 or newer";
function lib() {
  if (globalThis.TorikBotLib) return globalThis.TorikBotLib;
  let l; try { l = require(path.join(process.env.TORIKBOT_CORE || path.resolve(__dirname, "../../../core"), "src/shared")); } catch (e) { throw new Error(`${NEEDS} (${e.message})`); }
  if (!l.speed.__testMode) { l.speed.useMode("exact"); l.speed.__testMode = true; }
  return l;
}
module.exports = name => { const l = lib(); if (!l[name]) throw new Error(`${NEEDS} (no shared ${name})`); return l[name]; };
module.exports.pace = (bot, kind, ms) => lib().speed.wait(bot, kind, ms);
