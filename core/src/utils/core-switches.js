"use strict";
// rc.90 (2026-12-26): one setting for each core speed-up from rc.83 to rc.89, so any one of them
// can be switched off by itself, without a restart, if it misbehaves live. Each is on unless its
// setting says "off" (or false, 0, no). The settings are read every 2 s and a change is logged.
//
//   core_statement_cache     rc.83  one shared statement per SQL text, settings reads from memory
//   core_role_cache          rc.85  a bot's roles kept for up to 1 s
//   core_fast_block_changes  rc.86  Mineflayer's block change handlers replaced by faster copies
//   core_fluid_memo          rc.86  "is this block state a fluid?" remembered per state id
//   core_entity_sweep        rc.88  entities the server no longer sends dropped every 30 s
//   core_lazy_state          rc.89  a bot's state in list() built when first read
//   core_lite_block_changes  rc.103 a block change that keeps the block's type goes into the chunk
//                                  without building blocks or sending blockUpdate events
//   core_route_reset_filter  rc.104 the pathfinder keeps its route when a block beside it only opens
//                                  up, or when it digs a block the route planned to dig (route-resets.js)
//   core_partial_drop_guard  rc.104 a route that doesn't reach the goal (still planning, no way, out
//                                  of time) stops before a drop of more than 3 blocks (route-resets.js)
//   core_physics_lite_blocks rc.105 each bot's own physics tick reads light blocks (lite-physics.js)
//   core_light_buffers       rc.107 chunk light read from packets as bytes (light-buffers.js); a
//                                  change counts from the next core start
//   core_lazy_light          rc.107 a chunk column's light unpacked when first used (lazy-light.js)
//   core_tick_check          rc.108 the physics tick asks for the column under the bot, not a whole
//                                  block (tick-check.js)
//   core_walking             rc.128 the walking fixes for every bot (walking.js); "off" gives the old walking back
//   core_walking_ways        rc.131 steps the pathfinder doesn't know: ladders down, doors, water, small drops and gaps (ways.js)
//   core_walking_lava        rc.135 keeps clear of lava and fire, and walks out of lava (heat.js)
//   core_walking_lookout     rc.185 long walks plan the way round over all the land in view first (shared/lookout.js)
//   core_enderman_eyes       rc.143 walking and working bots don't look endermen in the eye either (enderman-eyes.js)
//   core_fall_catch          rc.184 catches a deadly fall with water or a ladder, or beside it (catch.js)
//   core_walking_leaps       rc.189 longer jumps when there is no other way: run-up, round corners, onto ladders (leaps.js); OFF unless set to "on"
//   core_load_watch          rc.148 measures whose work uses the processor, for the Performance page
//                                  (system/load); after "off" and "on" it is complete from the next start
//
// The route planner's switches, core_path_budget and core_path_block_memo, are in path-budget.js.
// They are on unless set to "off" as well (since rc.165 and rc.166).
// Hot paths read switches.on.<name>, a plain true/false.
const KEYS = Object.freeze({
  statementCache: "core_statement_cache",
  roleCache: "core_role_cache",
  fastBlockChanges: "core_fast_block_changes",
  fluidMemo: "core_fluid_memo",
  entitySweep: "core_entity_sweep",
  lazyState: "core_lazy_state",
  liteBlockChanges: "core_lite_block_changes",
  routeResetFilter: "core_route_reset_filter",
  partialDropGuard: "core_partial_drop_guard",
  physicsLite: "core_physics_lite_blocks",
  lightBuffers: "core_light_buffers",
  lazyLight: "core_lazy_light",
  tickCheck: "core_tick_check",
  walking: "core_walking",
  ways: "core_walking_ways",
  lava: "core_walking_lava",
  lookout: "core_walking_lookout",
  endermanEyes: "core_enderman_eyes",
  fallCatch: "core_fall_catch",
  leaps: "core_walking_leaps",
  loadWatch: "core_load_watch"
});
const REFRESH_MS = 2000;
const on = {};
// Off until the setting says on: a longer jump can take a bot to where no way leads back.
const STARTS_OFF = new Set(["leaps"]);
for (const name of Object.keys(KEYS)) on[name] = !STARTS_OFF.has(name);
const isOn = v => v != null && /^(on|true|1|yes)$/i.test(String(v).replace(/"/g, "").trim());
const isOff = v => v != null && /^(off|false|0|no)$/i.test(String(v).replace(/"/g, "").trim());
let reader = null, timer = null, logFn = null;

function say(message) {
  try { (logFn || require("./logger").log)("warn", message); } catch {}
}

// One query for all the settings: a function that returns Map(key -> stored value).
function readerFor(db) {
  const keys = Object.values(KEYS), sql = `SELECT key, value FROM settings WHERE key IN (${keys.map(() => "?").join(",")})`;
  return () => new Map(db.prepare(sql).all(...keys).map(r => [r.key, r.value]));
}

// Reads the settings again. A reader that fails leaves every switch as it was.
function refresh() {
  if (!reader) return false;
  let rows;
  try { rows = reader(); } catch { return false; }
  const get = k => rows instanceof Map ? rows.get(k) : rows ? rows[k] : undefined;
  for (const [name, key] of Object.entries(KEYS)) {
    const now = STARTS_OFF.has(name) ? isOn(get(key)) : !isOff(get(key));
    if (now !== on[name]) { on[name] = now; say(`Core speed-up ${key.slice(5)} switched ${now ? "on" : "off"} by the setting ${key}`); }
  }
  return true;
}

// start({ read, log }): read() -> Map or object of setting key -> value; log(level, message).
function start({ read, log, everyMs = REFRESH_MS } = {}) {
  if (typeof read === "function") reader = read;
  if (typeof log === "function") logFn = log;
  refresh();
  if (!timer) { timer = setInterval(refresh, everyMs); timer.unref?.(); }
}
function stop() { if (timer) clearInterval(timer); timer = null; }
// Tests: every switch back to how it starts, no reader, no timer.
function reset() { stop(); reader = null; logFn = null; for (const name of Object.keys(KEYS)) on[name] = !STARTS_OFF.has(name); }
const states = () => Object.fromEntries(Object.entries(KEYS).map(([name, key]) => [key, on[name] ? "on" : "off"]));

module.exports = { on, KEYS, isOff, readerFor, refresh, start, stop, reset, states, REFRESH_MS };
