"use strict";
// rc.108 (2026-12-27): every physics tick of every bot began by building a whole block, only to
// learn whether the chunk under the bot is loaded. Mineflayer's lib/plugins/physics.js checks
// `bot.blockAt(bot.entity.position) != null`, and blockAt makes a block object for that: state,
// properties, biome, light (which unpacks a lazy column's light, rc.107), block entity and a
// position. 20 bots x 20 ticks a second: 2.1% of TorikBot's busy time in the 12-27 17:47 profile.
// blockAt answers null exactly when the world has no column there (prismarine-world's getBlock
// returns null only when getColumnAt finds none), so the tick now asks for the column. Every other
// blockAt call is unchanged.
// How: before Mineflayer loads (session.js calls install() above its require of mineflayer), the
// physics plugin is read from disk and compiled with that one condition changed, into the module
// cache under its own file name, so Mineflayer's loader gets it from there. Every line keeps its
// number. If the condition isn't in the file exactly once (another Mineflayer), or Mineflayer is
// already loaded, nothing changes and stats.reason says why.
// core_tick_check = "off" in settings: the tick asks blockAt again (read every 2 s).
const fs = require("fs");
const path = require("path");
const Module = require("module");
const switches = require("../utils/core-switches");

const OLD = "if (bot.blockAt(bot.entity.position) != null) {";
const NEW = "if (torikTickCheck.loaded(bot)) {";
const stats = { installed: false, reason: "", columns: 0, blocks: 0, unloaded: 0 };
try { require("./path-budget").stats.tickCheck = stats; } catch {}   // shown by the probe's /probe-caches

// The question the physics tick asks: is the chunk under the bot loaded?
function loaded(bot) {
  const pos = bot.entity.position;
  if (!switches.on.tickCheck) { stats.blocks++; return bot.blockAt(pos) != null; }
  stats.columns++;
  const world = bot.world;
  if ((typeof world.getColumnAt === "function" ? world.getColumnAt(pos) : world.getBlock(pos)) != null) return true;
  stats.unloaded++;
  return false;
}

// The physics plugin's source with the check changed, and a require of this file put on the first
// line (after a "use strict" if the file starts with one), so no line moves. null when the check
// isn't there exactly once.
function patchSource(src, self = __filename) {
  if (typeof src !== "string") return null;
  const at = src.indexOf(OLD);
  if (at < 0 || src.indexOf(OLD, at + OLD.length) >= 0) return null;
  const body = src.slice(0, at) + NEW + src.slice(at + OLD.length);
  const head = `const torikTickCheck = require(${JSON.stringify(self)}); `;
  const strict = /^\s*(['"])use strict\1;?/.exec(body);
  return strict ? strict[0] + "; " + head + body.slice(strict[0].length) : head + body;
}

function install() {
  if (stats.installed) return false;
  stats.reason = "";
  let index;
  try { index = require.resolve("mineflayer"); } catch { stats.reason = "Mineflayer not found"; return false; }
  const dir = path.dirname(index);
  const file = path.join(dir, "lib", "plugins", "physics.js");
  if (require.cache[index] || require.cache[path.join(dir, "lib", "loader.js")] || require.cache[file]) {
    stats.reason = "Mineflayer was loaded before this";
    return false;
  }
  let src;
  try { src = fs.readFileSync(file, "utf8"); } catch { stats.reason = "no physics plugin at " + path.relative(dir, file); return false; }
  if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);
  const patched = patchSource(src);
  if (!patched) { stats.reason = "the physics tick's check isn't in the plugin exactly once"; return false; }
  try {
    const m = new Module(file, module);
    m.filename = file;
    m.paths = Module._nodeModulePaths(path.dirname(file));
    m._compile(patched, file);
    m.loaded = true;
    require.cache[file] = m;
  } catch (e) {
    stats.reason = "the changed plugin didn't compile: " + (e && e.message);
    return false;
  }
  stats.installed = true;
  return true;
}

module.exports = { install, loaded, patchSource, stats, OLD, NEW };
