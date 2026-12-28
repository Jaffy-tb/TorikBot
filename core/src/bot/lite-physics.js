"use strict";
// rc.105 (2026-12-27): light blocks for each bot's own physics tick. Mineflayer's physics plugin
// simulates every bot 20 times a second and reads the blocks around it through
// bot.blockAt(pos, false): a whole Block each time (chunk palette, light, sky light, biome and block
// entity lookups), 2.4% of all busy time in the 12-27 15:03 profile. prismarine-physics 1.11 reads
// only type, metadata, shapes, position, isWaterlogged and the state's properties from those
// blocks, so the light block the route search already uses (path-budget.js liteState: the same
// fields as a whole Block of that state, with light and block entity left empty) gives the same
// movement. A state without a light block (signs) is read the old way; an unloaded chunk gives
// null, as blockAt does. The setting core_physics_lite_blocks = off switches it off without a restart.
const switches = require("../utils/core-switches");
const pb = require("./path-budget");

const stats = { ticks: 0, lite: 0, full: 0, passed: 0 };
try { pb.stats.physicsLite = stats; } catch {}

// Mineflayer 4.39.0's physics world (lib/plugins/physics.js):
//   const world = { getBlock: (pos) => { return bot.blockAt(pos, false) } }
// Only a world whose getBlock is exactly that gets the light blocks; any other is left alone.
const PLUGIN_GETBLOCK = "(pos) => { return bot.blockAt(pos, false) }";
const checked = new WeakMap();   // getBlock function -> is it the plugin's
function isPluginWorld(world) {
  const fn = world && typeof world === "object" ? world.getBlock : null;
  if (typeof fn !== "function") return false;
  let ok = checked.get(fn);
  if (ok === undefined) {
    ok = false;
    try { ok = Function.prototype.toString.call(fn) === PLUGIN_GETBLOCK; } catch {}
    checked.set(fn, ok);
  }
  return ok;
}

// The blocks one bot's simulation reads. reset() before each simulation: the chunk column of the
// last read is kept while one runs (the world can't change during a synchronous simulation).
function liteWorldFor(bot) {
  const SP = { x: 0, y: 0, z: 0 };
  const ctx = { reg: null, kind: null, colWorld: null, cx: 0, cz: 0, col: null };
  const whole = pos => { stats.full++; return bot.blockAt(pos, false); };
  return {
    reset() { ctx.colWorld = null; ctx.col = null; },
    getBlock(pos) {
      const world = bot.world, reg = bot.registry;
      if (ctx.reg !== reg) { ctx.reg = reg; ctx.kind = reg ? pb.liteKind(reg) : null; }
      const kind = ctx.kind;
      if (!kind || !world || typeof world.getColumn !== "function") return whole(pos);
      const x = Math.floor(pos.x), y = Math.floor(pos.y), z = Math.floor(pos.z), cx = x >> 4, cz = z >> 4;
      let col;
      if (ctx.colWorld === world && ctx.cx === cx && ctx.cz === cz) col = ctx.col;
      else { col = world.getColumn(cx, cz); ctx.colWorld = world; ctx.cx = cx; ctx.cz = cz; ctx.col = col; }
      if (!col) return null;   // not loaded: what blockAt gives
      if (typeof col.getBlockStateId !== "function") return whole(pos);
      SP.x = x & 15; SP.y = y; SP.z = z & 15;
      const sid = col.getBlockStateId(SP);
      let t = kind.byState[sid];
      if (t === undefined) t = pb.liteState(kind, sid);
      if (t === null) return whole(pos);
      stats.lite++;
      return new kind.Lite(t, x, y, z);
    }
  };
}

// bot.physics is the object the plugin's tick calls simulatePlayer on (mineflayer sets
// bot.physics = physics), so wrapping its simulatePlayer covers every tick of this bot.
function wrap(bot) {
  const ph = bot && bot.physics, sim = ph && ph.simulatePlayer;
  if (typeof sim !== "function" || sim.torikLite) return false;
  const lite = liteWorldFor(bot);
  const simulatePlayerLite = function simulatePlayerLite(state, world) {
    if (!switches.on.physicsLite || !isPluginWorld(world)) { stats.passed++; return sim.call(this, state, world); }
    stats.ticks++;
    lite.reset();
    return sim.call(this, state, lite);
  };
  simulatePlayerLite.torikLite = true;
  simulatePlayerLite.original = sim;
  ph.simulatePlayer = simulatePlayerLite;
  return true;
}

function install(bot) {
  if (!bot || typeof bot.once !== "function") return;
  if (bot.physics) { try { wrap(bot); } catch {} return; }
  bot.once("inject_allowed", () => setImmediate(() => { try { wrap(bot); } catch {} }));
}

module.exports = { install, wrap, liteWorldFor, isPluginWorld, PLUGIN_GETBLOCK, stats };
