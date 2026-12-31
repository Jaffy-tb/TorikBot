// One real "end" listener per Minecraft connection.
// Core and every plugin clean up when a connection ends (bot.once("end", ...) in each
// plugin's onConnect hook), so a single bot carried 20+ "end" listeners and Node printed
// "MaxListenersExceededWarning: 11 end listeners added to [EventEmitter]" on every
// connection (the owner, 2026-12-16). Those listeners were not a leak (each bot object is
// thrown away with its listeners), but the warning hid real ones.
// install() routes every later bot.on/once/off("end", fn) through one list called from a
// single listener, so the bot keeps the normal limit of 10 and Node still warns if some
// other event really piles up listeners. Behaviour stays the same for callers: order,
// once/on, removeListener and listenerCount all work as before. A listener that throws
// is logged instead of stopping the cleanup of everything after it.
const EVENT = "end";

function install(bot, log = () => {}) {
  if (!bot || typeof bot.on !== "function" || bot.__torikEndHub) return bot?.__torikEndHub || null;
  const list = [];  // { fn, once }
  const orig = {
    on: bot.on, once: bot.once, addListener: bot.addListener, prependListener: bot.prependListener,
    prependOnceListener: bot.prependOnceListener, removeListener: bot.removeListener, off: bot.off,
    removeAllListeners: bot.removeAllListeners, listenerCount: bot.listenerCount, listeners: bot.listeners
  };
  const call = (l, args) => {
    try { l.fn.apply(bot, args); } catch (err) {
      try { log("error", "A connection-end cleanup failed", { error: err?.message || String(err), stack: String(err?.stack || "").split("\n").slice(0, 4).join(" | ") }); } catch {}
    }
  };
  let ended = false;
  const fire = function (...args) {
    ended = true;
    for (const l of list.slice()) {
      if (l.once) { const i = list.indexOf(l); if (i < 0) continue; list.splice(i, 1); }
      call(l, args);
    }
  };
  orig.on.call(bot, EVENT, fire);
  const add = (once, front) => function (event, fn) {
    if (event !== EVENT) return (front ? (once ? orig.prependOnceListener : orig.prependListener) : (once ? orig.once : orig.on)).call(this, event, fn);
    if (typeof fn !== "function") throw new TypeError('The "listener" argument must be of type function');
    front ? list.unshift({ fn, once }) : list.push({ fn, once });
    return this;
  };
  bot.on = bot.addListener = add(false, false);
  bot.once = add(true, false);
  if (orig.prependListener) bot.prependListener = add(false, true);
  if (orig.prependOnceListener) bot.prependOnceListener = add(true, true);
  const remove = function (event, fn) {
    if (event !== EVENT) return orig.removeListener.call(this, event, fn);
    for (let i = list.length - 1; i >= 0; i--) if (list[i].fn === fn) { list.splice(i, 1); break; }
    return this;
  };
  bot.removeListener = remove;
  if (orig.off) bot.off = remove;
  bot.removeAllListeners = function (event) {
    if (event === EVENT) { list.length = 0; return this; }
    if (event === undefined) list.length = 0;
    const r = orig.removeAllListeners.apply(this, arguments);
    if (event === undefined) orig.on.call(this, EVENT, fire);
    return r;
  };
  bot.listenerCount = function (event, ...rest) {
    return event === EVENT ? orig.listenerCount.call(this, event, ...rest) - 1 + list.length : orig.listenerCount.call(this, event, ...rest);
  };
  bot.listeners = function (event) {
    if (event !== EVENT) return orig.listeners.call(this, event);
    return orig.listeners.call(this, event).flatMap(f => f === fire ? list.map(l => l.fn) : [f]);
  };
  // rc.174: everyone still waiting for this connection's end hears it now, and only once (session.js,
  // before a new connection starts).
  const finish = reason => { if (ended) return; const now = list.splice(0); for (const l of now) call(l, [reason]); };
  bot.__torikEndHub = { size: () => list.length, finish };
  return bot.__torikEndHub;
}

module.exports = { install };
