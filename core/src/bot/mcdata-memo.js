"use strict";
// rc.83 (2026-12-26): Mineflayer's physics builds a PlayerState 20 times a second per bot, and
// each one calls require('minecraft-data')(bot.version). minecraft-data keeps the data itself,
// but first works out the version (toMajor -> new Version), which walks every known version
// and makes five closures each time: about 2.5% of all CPU with 20 bots (profile 2026-12-26).
// This remembers the answer per (version, preNetty) for every copy of minecraft-data loaded.
const path = require("path");

function memoize(mod) {
  const orig = mod && mod.exports;
  if (typeof orig !== "function" || orig.torikMemo) return false;
  const memo = new Map();
  const wrapped = function minecraftData(mcVersion, preNetty) {
    const key = `${mcVersion}|${preNetty ? 1 : 0}`;
    if (memo.has(key)) return memo.get(key);
    const data = orig(mcVersion, preNetty);
    memo.set(key, data);
    return data;
  };
  Object.assign(wrapped, orig);   // Version and the rest of its exports
  wrapped.torikMemo = true;
  wrapped.original = orig;
  mod.exports = wrapped;
  return true;
}

// rc.93: PlayerState's constructor (20 times a second per bot, and in every movement simulation)
// also calls require('minecraft-data') and require('prismarine-nbt'). Node takes its quick path
// only for a require() that first loaded the module from that same file, so each of these walked
// the module resolution again (package scope lookups, file stats): about 1% of all CPU in the
// 12-27 profiles. prismarine-physics's own require() now remembers what each name gave it.
// Patched after minecraft-data above, so it remembers the memoized minecraft-data.
function memoRequire(mod) {
  if (!mod || typeof mod.require !== "function" || mod.torikRequireMemo) return false;
  const req = mod.require, memo = new Map();
  mod.require = function requireMemo(id) {
    if (memo.has(id)) return memo.get(id);
    const exp = req.call(this, id);
    memo.set(id, exp);
    return exp;
  };
  mod.torikRequireMemo = memo;
  return true;
}

function install() {
  try { require("minecraft-data"); } catch {}
  for (const user of ["prismarine-physics", "mineflayer", "mineflayer-pathfinder", "prismarine-registry"]) {
    try { require(require.resolve("minecraft-data", { paths: [path.dirname(require.resolve(user))] })); } catch {}
  }
  let n = 0;
  for (const [file, mod] of Object.entries(require.cache)) if (/[\\/]minecraft-data[\\/]index\.js$/.test(file) && memoize(mod)) n++;
  try { require("prismarine-physics"); } catch {}
  for (const user of ["mineflayer", "mineflayer-pathfinder"]) {
    try { require(require.resolve("prismarine-physics", { paths: [path.dirname(require.resolve(user))] })); } catch {}
  }
  for (const [file, mod] of Object.entries(require.cache)) if (/[\\/]prismarine-physics[\\/]index\.js$/.test(file)) memoRequire(mod);
  return n;
}

module.exports = { install, memoize, memoRequire };
