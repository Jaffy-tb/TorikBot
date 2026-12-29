// Storage bot speed. Since storage 1.20.0 this follows the one bot speed setting for every
// bot (Settings → General → Bot speed, core rc.27):
//   vanilla (shown here as "normal"): player-like. Paced clicks, a glance before each chest,
//           head follows the path.
//   fast:   no glance pause, shorter waits at Drop-Off chests, faster scans, shift-click
//           batches and parkour jumps, with click pacing that adjusts itself: the server
//           ignoring clicks slows it down, clean clicks speed it back up (core speed.js).
// Every click is still confirmed by the server either way, so fast mode can't lose items.
const settings = require("./settings");
const MODES = ["normal", "fast"];
let override = null;   // tests
const core = () => globalThis.TorikBotShared?.speed || null;
const storageBot = () => { try { return require("../host/connection").getBot(); } catch { return null; } };
function mode() {
  if (override) return override;
  const c = core();
  return c && c.mode() === "fast" ? "fast" : "normal";
}
// Kept for the old /api/organize/speed route: changes the setting for every bot.
function setMode(m) {
  if (!MODES.includes(m)) throw Error("Speed must be normal or fast");
  const c = core(); if (!c) throw Error("Bot speed lives in Settings → General (needs core rc.27 or newer)");
  c.setMode(m === "fast" ? "fast" : "vanilla");
  return m;
}
function useMode(m) { override = m || null; }   // tests
// Delay for this kind of step: the core pace for the storage bot (adapts in fast mode).
function paced(kind, base, fastCap) {
  const c = core();
  if (override || !c) return mode() === "fast" ? Math.min(base, fastCap) : base;
  return c.delay(storageBot(), kind, base);
}
function profile() {
  const fast = mode() === "fast", delay = settings.transferClickDelayMs ?? 350;
  return {
    mode: mode(),
    clickDelayMs: paced("click", delay, 120),
    openSettleMs: paced("wait", 150, 50),
    glance: !fast,
    batchWaitMs: fast ? paced("wait", Math.min(settings.dropBatchWaitMs ?? 5000, 1500), 1500) : (settings.dropBatchWaitMs ?? 5000),
    // 1.28.4: how long to stay at a Drop-Off chest nobody else has open, with items picked up / with none.
    batchQuickMs: fast ? paced("wait", Math.min(settings.dropBatchWaitMs ?? 5000, 500), 500) : (settings.dropBatchWaitMs ?? 5000),
    batchEmptyMs: fast ? paced("wait", Math.min(settings.dropBatchWaitMs ?? 5000, 250), 250) : (settings.dropBatchWaitMs ?? 5000),
    scanDelayMs: fast ? paced("wait", Math.min(settings.scanDelayMs ?? 1200, 400), 400) : (settings.scanDelayMs ?? 1200),
    parkour: fast,
    // Fast: shift-click several stacks in a row (this many ms apart) and check them with the
    // server once, at the Drop-Off chest and when depositing.
    shiftBatch: fast,
    shiftGapMs: fast ? paced("click", Math.min(delay, 60), 60) : delay
  };
}
// Signals for the adaptive pace: a click the server applied or ignored.
function report(signal, detail) { try { core()?.report(storageBot(), signal, detail); } catch {} }
// Walking: fast mode lets the pathfinder sprint and jump gaps (unless the server has been
// pushing the bot back); normal keeps the core's settings.
function applyMovement(bot) {
  const m = bot?.pathfinder?.movements; if (!m) return;
  const c = core();
  if (c && !override) { c.tuneMovements(bot, m, { parkour: true }); return; }
  m.allowSprinting = true;
  m.allowParkour = mode() === "fast";
}
module.exports = { MODES, mode, setMode, useMode, profile, report, applyMovement, delay: paced };
