// rc.70 (live 2026-12-21): a walk timeout of "distance x 1500 ms", worked out while a bot's
// position still read as 0,0,0 (just after a reconnect or teleport), came to billions of ms
// (a storage far from 0,0). Node can't hold a timer over 2^31-1 ms: it warns
// (TimeoutOverflowWarning) and fires it after 1 ms, so the walk "took too long" at once.
// Every plugin builds its own timeouts, so the limit is fixed here once: a delay over the
// largest Node allows (or Infinity) waits that longest time (about 24.8 days) instead.
const util = require("util");
const MAX = 2147483647;
function clamp(name) {
  const orig = globalThis[name];
  if (typeof orig !== "function" || orig.__torikClamped) return;
  const wrapped = function (fn, ms, ...args) {
    if (typeof ms === "number" && ms > MAX) ms = MAX;
    return orig.call(this, fn, ms, ...args);
  };
  Object.defineProperty(wrapped, "name", { value: name });
  if (orig[util.promisify.custom]) wrapped[util.promisify.custom] = orig[util.promisify.custom];
  wrapped.__torikClamped = true;
  globalThis[name] = wrapped;
}
clamp("setTimeout");
clamp("setInterval");
// rc.71: code that took setTimeout from the timers module gets the clamped one too.
try { const timers = require("timers"); timers.setTimeout = globalThis.setTimeout; timers.setInterval = globalThis.setInterval; } catch {}
// rc.71: rc.70 still saw one TimeoutOverflowWarning (a librarian walk right after a death),
// so some timer doesn't go through the global. Log where it came from to find it.
process.on("warning", w => {
  if (w && w.name === "TimeoutOverflowWarning") console.warn(`[timer-clamp] ${w.message} Created at:\n${String(w.stack || "").split("\n").slice(1, 14).join("\n")}`);
});
module.exports = { MAX };
