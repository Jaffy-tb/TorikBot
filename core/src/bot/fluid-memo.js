"use strict";
// rc.86 (2026-12-26): on 26.1 every chunk section counts the fluid blocks in it, and each block
// change asked "is this a fluid?" up to four times, building a whole Block for the old and the new
// state every time (prismarine-chunk 1.41.0, PaletteChunkSection set()). The answer depends only
// on the state id, so it is now worked out once per state id and remembered: the same counts,
// without the Blocks (1.1% of all CPU in the 12-26 profile, most of it from block updates at the
// farms). Applied only when set() is exactly the code copied here (a fingerprint of its source).
const crypto = require("crypto");
const path = require("path");
const switches = require("../utils/core-switches");

const SET_SHA1 = "6bec35718447c2bec5064f67678ee9f362bb118f";
const FLUIDS = ["water", "lava"];
const fingerprint = fn => crypto.createHash("sha1").update(Function.prototype.toString.call(fn).replace(/\s+/g, " ").trim()).digest("hex");

function fluidTest(Block) {
  const known = new Map();   // state id -> is it a fluid
  return stateId => {
    let v = known.get(stateId);
    if (v === undefined) { const b = Block.fromStateId(stateId); v = !!(FLUIDS.includes(b.name) || b.isWaterlogged); known.set(stateId, v); }
    return v;
  };
}

function patchSection(ChunkSection, Block) {
  const proto = ChunkSection && ChunkSection.prototype, original = proto && proto.set;
  if (typeof original !== "function" || original.torikFluidMemo || !Block || typeof Block.fromStateId !== "function") return false;
  if (fingerprint(original) !== SET_SHA1) return false;
  const isFluid = fluidTest(Block);
  const set = function set(pos, stateId) {
    if (!switches.on.fluidMemo) return original.call(this, pos, stateId);   // rc.90: core_fluid_memo = off
    const blockIndex = (pos.y << 8) | (pos.z << 4) | pos.x;
    const oldBlock = this.get(pos);
    if (stateId === 0 && oldBlock !== 0) this.solidBlockCount -= 1;
    else if (stateId !== 0 && oldBlock === 0) this.solidBlockCount += 1;
    if (this.hasFluidCount) {
      const now = isFluid(stateId), was = isFluid(oldBlock);
      if (!now && was) this.fluidCount -= 1;
      else if (now && !was) this.fluidCount += 1;
    }
    this.data = this.data.set(blockIndex, stateId);
    this.palette = this.data.palette;
  };
  set.torikFluidMemo = true; set.original = original;
  proto.set = set;
  return true;
}

// Wraps prismarine-chunk's section factory, so every chunk class made from now on (Mineflayer
// makes one per bot when it joins) gets the remembered fluid test.
function install() {
  let file;
  try { file = require.resolve("prismarine-chunk/src/pc/common/PaletteChunkSection", { paths: [path.dirname(require.resolve("mineflayer"))] }); } catch { return false; }
  require(file);
  const mod = require.cache[file];
  if (!mod || typeof mod.exports !== "function" || mod.exports.torikFluidMemo) return false;
  const factory = mod.exports;
  const wrapped = function chunkSectionWithFluidMemo(Block) { const C = factory(Block); try { patchSection(C, Block); } catch {} return C; };
  wrapped.torikFluidMemo = true; wrapped.original = factory;
  mod.exports = wrapped;
  return true;
}

module.exports = { install, patchSection, fluidTest, fingerprint, SET_SHA1 };
