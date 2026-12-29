// Reading what stands in the world: as a plan to build again, or to find where lights are missing.
const { Vec3 } = require("vec3");
const { Blueprint, MAX_CELLS } = require("./blueprint");
const spawn = require("./spawn");
const bad = (m, status = 400) => Object.assign(new Error(m), { status });
function viewOf(bot, f) { const v = new Vec3(0, 0, 0); return (x, y, z) => { const c = bot.world?.getColumn?.(x >> 4, z >> 4); if (!c) return null; v.x = x & 15; v.y = y; v.z = z & 15; return f.describe(c.getBlockStateId(v) || 0); }; }
function read(at, box) {
  const sx = box.x2 - box.x1 + 1, sy = box.y2 - box.y1 + 1, sz = box.z2 - box.z1 + 1; if (sx * sy * sz > Math.min(MAX_CELLS, 2000000)) throw bad("That is too big to read in one go");
  const bp = new Blueprint(sx, sy, sz);
  for (let y = 0; y < sy; y++) for (let z = 0; z < sz; z++) for (let x = 0; x < sx; x++) {
    const d = at(box.x1 + x, box.y1 + y, box.z1 + z); if (!d) throw bad("The bot can't see all of that place. Stand it in the middle.", 409);
    bp.cells[bp.at(x, y, z)] = d.name === "water" && d.props.level !== "0" ? bp.code("water", { flow: "true" }) : bp.code(d.name, d.props);
  }
  return bp;
}
// Natural ground around a copied building isn't part of it.
function onlyBuilt(bp, f) {
  for (let c = 2; c < bp.palette.length; c++) { const w = bp.palette[c], d = f.of(w.name, w.props); if (d?.natural && /^(stone|deepslate|bedrock|granite|diorite|andesite|tuff|grass_block|netherrack|end_stone)$/.test(w.name)) for (let i = 0; i < bp.cells.length; i++) if (bp.cells[i] === c) bp.cells[i] = 0; }
}
// Only what has to be added so that no normal mob can spawn there: lights, never slabs or digging.
function lights(bp, f, { lamp = "torch" } = {}) {
  const before = bp.cells.slice(), report = spawn.proof(bp, f, { blocks: false, light: true, minLight: 1, lamp, ceiling: null, slab: null, floors: false });
  const plan = new Blueprint(bp.sx, bp.sy, bp.sz);
  for (let i = 0; i < before.length; i++) if (bp.cells[i] !== before[i]) { const w = bp.palette[bp.cells[i]]; plan.cells[i] = plan.code(w.name, w.props); }
  return { plan, report };
}
module.exports = { viewOf, read, onlyBuilt, lights };
