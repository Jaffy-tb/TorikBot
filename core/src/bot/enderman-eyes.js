"use strict";
// An enderman attacks whoever looks it in the eye, from up to 64 blocks away, and a bot that stands idle
// keeps looking wherever it looked last. So a bot with nothing to do looks at its feet while an enderman is
// around. A bot with a job, a walk, an open window or a plugin holding it is left alone: that looks where
// it has to.
//
// rc.143, watch(): busy bots too. A walking bot looked exactly level, and an enderman's eyes are 0.93 blocks above a
// player's. The game counts it as looked in the eye within about sqrt(0.05 / distance) radians, so on level
// ground every enderman straight ahead from 17 to 64 blocks away was. Now, with endermen around:
//  - a look that only gives the direction to walk in (pitch 0) goes down to a height where no enderman's
//    eyes are, whichever way the bot turns;
//  - so does the look the server gives with a teleport, and one that is left over from something done;
//  - a look at a block, a chest or a mob stays as it is while the bot is at it: digging, an open window,
//    using an item, and a moment after each such look.
// The setting core_enderman_eyes = "off" gives the old way back (only idle bots look down).
const switches = require("../utils/core-switches");
const DOWN = -Math.PI / 2, REACH = 64, EVERY_MS = 1000;

const hasJob = (jobs, id) => Object.values(jobs || {}).some(j => { try { return !!j?.has?.(id); } catch { return false; } });
function idle(bot) {
  if (!bot.entity?.position || bot.targetDigBlock || bot.currentWindow || bot.usingHeldItem || bot.torikHold) return false;
  if (bot.pathfinder?.goal || bot.pathfinder?.isMoving?.()) return false;   // isMoving also while it flies
  return !["forward", "back", "left", "right", "jump"].some(k => bot.controlState?.[k]);
}
const near = bot => Object.values(bot.entities || {}).some(e => e?.name === "enderman" && e.position && e.position.distanceTo(bot.entity.position) <= REACH);

// True when it turned the head.
async function lookAway(bot, id, jobs = globalThis.TorikBotShared?.jobs) {
  if (!idle(bot) || bot.entity.pitch <= DOWN + 0.05 || !near(bot) || hasJob(jobs, id)) return false;
  await bot.look(bot.entity.yaw, DOWN, true);
  return true;
}

const FAR = 72, EYES = 2.55, SNEAK = 0.35, SCAN = 20, AGAIN = 4, FRESH = 6, STALE = 30;   // blocks and ticks
const HEIGHTS = [-0.35, -0.6, -0.75, DOWN];   // radians; down to -0.75 a block placed by the look still faces sideways
const STEP = 0.15 * Math.PI / 180;            // Mineflayer turns in these steps, as a mouse does
const cone = d => Math.sqrt(0.05 / Math.max(d, 0.5));
function watch(bot) {
  const look = bot.look; if (typeof look !== "function" || bot.torikEyes) return null;
  let men = [], tick = 0, scanned = -Infinity, down = null, aimed = false, at = 0;
  const w = bot.torikEyes = { get down() { return down; }, get aimed() { return aimed; } };
  const on = () => switches.on.endermanEyes !== false;
  const eye = () => bot.entity.position.y + (bot.entity.eyeHeight || 1.62);
  // How high its eyes are for the bot, standing or sneaking, with the cone around them.
  const clear = (pitch, spare) => men.every(e => {
    const p = bot.entity.position, h = Math.hypot(e.position.x - p.x, e.position.z - p.z), dy = e.position.y + EYES - p.y - 1.62, d = Math.hypot(h, dy); if (d > FAR) return true;
    const m = cone(d) * spare + 0.02; return pitch < Math.atan2(dy, h) - m || pitch > Math.atan2(dy + SNEAK, h) + m;
  });
  function seen() {   // is one looked in the eye right now, or nearly?
    const p = bot.entity.position, { yaw, pitch } = bot.entity, y = eye(), c = Math.cos(pitch), v = [-Math.sin(yaw) * c, Math.sin(pitch), -Math.cos(yaw) * c];
    return men.some(e => { const x = e.position.x - p.x, u = e.position.y + EYES - y, z = e.position.z - p.z, d = Math.hypot(x, u, z); return d <= FAR && Math.acos(Math.max(-1, Math.min(1, (x * v[0] + u * v[1] + z * v[2]) / d))) < cone(d) * 1.5 + 0.03; });
  }
  function around() {
    if (tick - scanned >= SCAN) { scanned = tick; const p = bot.entity.position; men = Object.values(bot.entities || {}).filter(e => e?.name === "enderman" && e.position && e.position.distanceTo(p) <= FAR + 8); down = men.length ? down : null; }
    if (men.length && (down === null || tick % AGAIN === 0) && !(down !== null && clear(down, 1.2))) down = HEIGHTS.find(h => clear(h, 1.5)) ?? DOWN;
    return men.length > 0;
  }
  const lookAt = bot.lookAt; let atPoint = false;   // a point at eye height gives pitch 0 too, for a block or for a straight walk
  if (typeof lookAt === "function") bot.lookAt = function (...a) { atPoint = true; try { return lookAt.apply(this, a); } finally { atPoint = false; } };
  bot.look = function (yaw, pitch, ...rest) {
    aimed = pitch !== 0 || atPoint && !bot.controlState?.forward; at = tick;
    if (!aimed && on() && down !== null) pitch = down;
    return look.call(this, yaw, pitch, ...rest);
  };
  // Items are thrown where the bot looks, a whole bag takes a while.
  for (const k of ["toss", "tossStack"]) { const f = bot[k]; if (typeof f === "function") bot[k] = function (...a) { at = tick + 10; return f.apply(this, a); }; }
  bot.on("entitySpawn", e => { if (e?.name === "enderman") scanned = -Infinity; });
  bot.on("forcedMove", () => { aimed = false; scanned = -Infinity; });
  bot.on("physicsTick", () => {   // right before Mineflayer sends this tick's look
    tick++; w.last = Date.now();
    if (!on()) { down = null; men = []; scanned = -Infinity; return; }
    if (!bot.entity?.position || !around() || bot.targetDigBlock || bot.currentWindow || bot.usingHeldItem || bot.entity.elytraFlying) return;
    if (aimed) { if (tick - at < FRESH || tick - at < STALE && !seen()) return; aimed = false; }
    const off = Math.round((down - bot.entity.pitch) / STEP) * STEP; if (off) bot.entity.pitch += off;
  });
  return w;
}

function install(bot, id, { everyMs = EVERY_MS } = {}) {
  const ready = () => { try { watch(bot); } catch {} };
  if (bot.pathfinder?.goal !== undefined && bot.look) ready(); else bot.once("inject_allowed", ready);
  const timer = setInterval(() => { if (switches.on.endermanEyes !== false && Date.now() - (bot.torikEyes?.last || 0) < 1000) return; lookAway(bot, id).catch(() => {}); }, everyMs); timer.unref?.();
  bot.once("end", () => clearInterval(timer));
}
module.exports = { install, watch, lookAway, idle, DOWN };
