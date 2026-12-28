"use strict";
// rc.88 (2026-12-26): drop entities the server no longer sends to this bot.
// Live, about 4.5 hours after a restart, every bot held 1,300 to 3,400 entities, but only 2 to 260
// of them were within 96 blocks. Mineflayer forgets an entity only when the server says it is gone,
// and it makes a blank one (no type, at 0,0,0) for any packet about an entity it was never shown,
// so those stay for the whole session. Everything that scans bot.entities walks all of them: the
// route planner's entity check, nearest-entity lookups, the player list handler (once per player
// per update), Combat's target search and Gathering's safety check.
//
// The server sends an entity only while its chunk is one it has sent to this bot, and sends a fresh
// spawn when it is again. So every SWEEP_MS this drops, with the same steps as Mineflayer's own
// entity_destroy handler:
//   - an entity whose chunk column the bot doesn't have (it gets no more updates), and
//   - an entity that was never spawned (no type) and still wasn't at the sweep before.
// The bot itself and what it rides are never dropped.
const switches = require("../utils/core-switches");
const SWEEP_MS = 30000;
const stats = { sweeps: 0, dropped: 0, untyped: 0, lastAt: null };

function farAway(bot, e) {
  const p = e.position;
  if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z)) return false;
  try { return !bot.world.getColumnAt(p); } catch { return false; }
}

// One sweep now. `seen` holds the never-spawned entities found by the sweep before.
// Returns { dropped, untyped, kept, seen } (seen: the set for the next sweep).
function sweep(bot, seen = new WeakSet()) {
  const out = { dropped: 0, untyped: 0, kept: 0, seen: new WeakSet() };
  if (!switches.on.entitySweep) return out;   // rc.90: core_entity_sweep = off
  if (!bot || !bot.entities || !bot.entity || !bot.world) return out;
  const me = bot.entity, ride = me.vehicle || null;
  for (const id of Object.keys(bot.entities)) {
    const e = bot.entities[id];
    if (!e || e === me || e === ride) { out.kept++; continue; }
    const blank = !e.type;
    const drop = farAway(bot, e) || (blank && seen.has(e));
    if (!drop) { if (blank) out.seen.add(e); out.kept++; continue; }
    // Same steps as Mineflayer's entity_destroy handler (lib/plugins/entities.js).
    try { bot.emit("entityGone", e); } catch {}
    e.isValid = false;
    const pl = e.username && bot.players ? bot.players[e.username] : null;
    if (pl && pl.entity === e) pl.entity = null;
    delete bot.entities[id];
    out.dropped++; if (blank) out.untyped++;
  }
  stats.sweeps++; stats.dropped += out.dropped; stats.untyped += out.untyped; stats.lastAt = Date.now();
  return out;
}

function install(bot, log = () => {}) {
  let seen = new WeakSet(), told = false;
  const timer = setInterval(() => {
    let r; try { r = sweep(bot, seen); } catch { return; }
    seen = r.seen;
    // Once per session, the first time it matters, so the log shows the leak is handled.
    if (!told && r.dropped >= 100) { told = true; log("info", `Dropped ${r.dropped} entities the server no longer sends (${r.untyped} never spawned); kept ${r.kept}`); }
  }, SWEEP_MS);
  timer.unref?.();
  bot.once("end", () => clearInterval(timer));
  return { stop: () => clearInterval(timer) };
}

module.exports = { install, sweep, stats, SWEEP_MS };
