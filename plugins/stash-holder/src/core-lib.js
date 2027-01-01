// Helpers several plugins share (window clicks, opening chests, /home teleports, block
// search, chest titles) and the bot speed service live once in core, core/src/shared,
// since core rc.125. Core puts them on globalThis.TorikBotLib before plugins load; the
// tests find core next to plugins/ (or at TORIKBOT_CORE).
const path = require("path");
const NEEDS = "this plugin needs TorikBot core rc.125 or newer";
function lib() {
  if (globalThis.TorikBotLib) return globalThis.TorikBotLib;
  let l;
  try { l = require(path.join(process.env.TORIKBOT_CORE || path.resolve(__dirname, "../../../core"), "src/shared")); }
  catch (e) { throw new Error(`${NEEDS} (${e.message})`); }
  // Outside core (tests): delays exactly as written.
  if (!l.speed.__testMode) { l.speed.useMode("exact"); l.speed.__testMode = true; }
  return l;
}
module.exports = name => { const l = lib(); if (!l[name]) throw new Error(`${NEEDS} (no shared ${name})`); return l[name]; };
module.exports.speed = () => lib().speed;
// Bot speed shortcuts: await pace(bot, "click", 250); report(bot, "click-ignored").
module.exports.pace = (bot, kind, ms) => lib().speed.wait(bot, kind, ms);
module.exports.delay = (bot, kind, ms) => lib().speed.delay(bot, kind, ms);
module.exports.report = (bot, signal, detail) => { try { lib().speed.report(bot, signal, detail); } catch {} };
