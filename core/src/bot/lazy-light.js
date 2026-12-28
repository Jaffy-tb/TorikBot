"use strict";
// rc.107: a chunk column's light is unpacked when something first uses it, not when it arrives.
// Mineflayer hands every chunk's sky light and block light to prismarine-chunk, which unpacks each
// 2048-byte section into its own bit array, four bytes at a time: about 3% of all busy time in the
// 12-27 profiles. TorikBot looks at light only where a whole Block is built (Block.light and
// .skyLight; Gathering's tree check reads skyLight). The route planner and each bot's physics read
// light blocks without light, so most columns, above all those at the edge of view, never need it.
// Each column now keeps the light updates it gets, in order, as one compact copy of the bytes, and
// replays them through prismarine-chunk's own loadParsedLight the first time anything reads or
// writes its light. The values are the same; only when the work happens changes. A column keeps at
// most MAX_KEPT updates; the next one replays those first. An update whose sections aren't the
// normal 2048 bytes is applied at once, so a bad packet fails where it always did.
// Setting core_lazy_light = "off" goes back to unpacking at once (a column that still keeps updates
// replays them first).
const path = require("path");
const switches = require("../utils/core-switches");

const MAX_KEPT = 4;
const SECTION_BYTES = 2048;
const stats = { kept: 0, replayed: 0, unpacked: 0, atOnce: 0, capped: 0, errors: 0 };
try { require("./path-budget").stats.lazyLight = stats; } catch {}   // shown by the probe's /probe-caches

// True when every section in the list is 2048 bytes (Buffers or arrays of numbers).
function normal(list) {
  if (!Array.isArray(list)) return false;
  for (const x of list) if (!x || x.length !== SECTION_BYTES) return false;
  return true;
}
const masks = (a, b, c, d) => Array.isArray(a) && Array.isArray(b) && Array.isArray(c) && Array.isArray(d);

// One Buffer for all sections of one light list; each section a view into it. The list may hold
// Buffers (slices of the whole packet, which must not be kept alive) or plain arrays of numbers.
function compact(list) {
  if (!Array.isArray(list) || !list.length) return list;
  const all = Buffer.allocUnsafe(list.length * SECTION_BYTES);
  return list.map((x, i) => { const v = all.subarray(i * SECTION_BYTES, (i + 1) * SECTION_BYTES); v.set(x); return v; });
}

function patchColumn(C) {
  const proto = C && C.prototype;
  if (!proto || proto.torikLazyLight || typeof proto.loadParsedLight !== "function") return false;
  const load = proto.loadParsedLight;
  function settle(col) {
    const later = col.torikLightLater;
    col.torikLightLater = null;
    stats.unpacked++;
    for (const a of later) {
      stats.replayed++;
      try { load.call(col, a[0], a[1], a[2], a[3], a[4], a[5]); } catch { stats.errors++; }
    }
  }
  proto.loadParsedLight = function loadParsedLightLater(skyLight, blockLight, skyLightMask, blockLightMask, emptySkyLightMask, emptyBlockLightMask) {
    if (!switches.on.lazyLight || !normal(skyLight) || !normal(blockLight) || !masks(skyLightMask, blockLightMask, emptySkyLightMask, emptyBlockLightMask)) {
      if (this.torikLightLater) settle(this);
      stats.atOnce++;
      return load.call(this, skyLight, blockLight, skyLightMask, blockLightMask, emptySkyLightMask, emptyBlockLightMask);
    }
    if (this.torikLightLater && this.torikLightLater.length >= MAX_KEPT) { stats.capped++; settle(this); }
    (this.torikLightLater || (this.torikLightLater = [])).push([compact(skyLight), compact(blockLight), skyLightMask, blockLightMask, emptySkyLightMask, emptyBlockLightMask]);
    stats.kept++;
  };
  // Everything in the class that reads or writes the light sections or their masks. getBlock,
  // setBlock and loadSection reach them only through these.
  const one = name => { const f = proto[name]; if (typeof f === "function") proto[name] = function (a) { if (this.torikLightLater) settle(this); return f.call(this, a); }; };
  const two = name => { const f = proto[name]; if (typeof f === "function") proto[name] = function (a, b) { if (this.torikLightLater) settle(this); return f.call(this, a, b); }; };
  for (const name of ["getBlockLight", "getSkyLight", "dumpLight", "toJson"]) one(name);
  for (const name of ["setBlockLight", "setSkyLight", "_loadBlockLightNibbles", "_loadSkyLightNibbles"]) two(name);
  proto.torikLightSettle = function () { if (this.torikLightLater) settle(this); };
  proto.torikLazyLight = true;
  return true;
}

// Wraps prismarine-chunk's column factory for 1.18 and later, so every column class made from now
// on (Mineflayer makes one per bot when it joins) keeps light for later.
function install() {
  let file;
  try { file = require.resolve("prismarine-chunk/src/pc/1.18/ChunkColumn", { paths: [path.dirname(require.resolve("mineflayer"))] }); } catch { return false; }
  require(file);
  const mod = require.cache[file];
  if (!mod || typeof mod.exports !== "function" || mod.exports.torikLazyLight) return false;
  const factory = mod.exports;
  const wrapped = function chunkColumnLazyLight(Block, mcData) { const C = factory(Block, mcData); try { patchColumn(C); } catch {} return C; };
  wrapped.torikLazyLight = true; wrapped.original = factory;
  mod.exports = wrapped;
  return true;
}

module.exports = { install, patchColumn, compact, normal, stats, MAX_KEPT };
