// What stands on top of a chest: a chest opens under a slab, stairs or glass, and never under a whole block. A single room
// takes care of that by itself, but on several floors the walls and floors of the rooms above come down on the storage room
// (140 of its 1,134 chest blocks couldn't be opened, one of the dump chests among them).
const CHEST = /^(trapped_)?chest$/;
// Whole blocks that let a chest open all the same: the game doesn't count them as solid.
const OPEN = /(^|_)(glass|leaves|glowstone|sea_lantern|ice|beacon|observer|redstone_block|piston|barrier|spawner)$/;
// What only holds on a whole face, on top of it or at its side.
const NEEDS = /rail$|torch$|lantern$|_carpet$|_door$|_button$|_pressure_plate$|_sign$|_banner$|^(comparator|repeater|redstone_wire|lever|ladder|tripwire_hook|flower_pot|snow|bell|candle|cake|scaffolding)$/;
const SIDES = { north: [0, 0, 1], south: [0, 0, -1], west: [1, 0, 0], east: [-1, 0, 0] };   // where a thing on a wall that faces that way hangs on
const FULL = "0,0,0,1,1,1";
const shuts = (f, w) => { if (!w || w.name === "air" || OPEN.test(w.name)) return false; const d = f.of(w.name, w.props); return !!d && d.boxes.length === 1 && d.boxes[0].join() === FULL; };
// The chests nobody could open: [{ x, y, z, name }] with the place of the block on top.
function shut(bp, f) {
  const codes = bp.palette.map(w => !!w && CHEST.test(w.name)), whole = bp.palette.map(w => shuts(f, w)), up = bp.sx * bp.sz, out = [];
  for (let i = 0; i + up < bp.cells.length; i++) if (codes[bp.cells[i]] && whole[bp.cells[i + up]]) { const p = bp.xyz(i + up); out.push({ ...p, i: i + up, name: bp.palette[bp.cells[i + up]].name }); }
  return out;
}
// Something that needs a whole face to hold on to stands on it or hangs at its side.
function carries(bp, { x, y, z }) {
  if (NEEDS.test(bp.get(x, y + 1, z)?.name) && !/wall_|ladder|tripwire/.test(bp.get(x, y + 1, z).name)) return true; const under = bp.get(x, y - 1, z); if (/lantern$|bell$/.test(under?.name)) return true;
  return Object.entries(SIDES).some(([, [a, , c]]) => { const w = bp.get(x - a, y, z - c); return !!w && NEEDS.test(w.name) && /wall_|button|lever|ladder|tripwire|bell/.test(w.name) && !!SIDES[w.props.facing] && SIDES[w.props.facing][0] === a && SIDES[w.props.facing][2] === c; });
}
// Puts something over every chest that lets it open. put(x, y, z, name, props): how it gets into the plan. wall: the
// block the base is made of; only that one is swapped. Anything else has its reason to be there (soil, a lamp), so there
// the chest goes instead, both halves of it. Chests with a job by the door are never taken away. -> { swapped, gone }
function free(bp, f, { wall, slab, glass = "glass", put }) {
  const jobs = new Set(bp.areas.flatMap(a => (a.chests || []).filter(c => c.role && c.role !== "storage").map(c => `${c.x},${c.y},${c.z}`))); let swapped = 0, gone = 0;
  const lid = (x, y, z) => { const c = !slab || carries(bp, { x, y, z }); put(x, y, z, c ? glass : slab, c ? {} : { type: "bottom" }); };
  for (const p of shut(bp, f)) {
    const { x, y, z } = p, w = bp.get(x, y, z); if (!shuts(f, w)) continue; const low = bp.get(x, y - 1, z);
    if (w.name === wall || jobs.has(`${x},${y - 1},${z}`)) { lid(x, y, z); swapped++; continue; }
    const t = low.props.type, d = { north: [1, 0], south: [-1, 0], east: [0, 1], west: [0, -1] }[low.props.facing] || [0, 0], k = t === "left" ? 1 : t === "right" ? -1 : 0;
    for (const [a, b] of k ? [[x, z], [x + d[0] * k, z + d[1] * k]] : [[x, z]]) if (CHEST.test(bp.get(a, y - 1, b)?.name)) { lid(a, y - 1, b); bp.after.delete(bp.at(a, y - 1, b)); gone++; }
  }
  return { swapped, gone };
}
// A plan that was made before: its own wall blocks over chests become slabs. Nothing else in it changes. -> how many
function adopt(bp, f, wall) {
  if (!wall) return 0; const slab = [`${wall}_slab`, `${wall.replace(/s$/, "")}_slab`, `${wall.replace(/_planks$|_block$/, "")}_slab`].find(n => f.has(n)); let n = 0;
  for (const { x, y, z, i, name } of shut(bp, f)) if (name === wall) { const c = !slab || carries(bp, { x, y, z }); bp.cells[i] = bp.code(c ? "glass" : slab, c ? {} : { type: "bottom" }); bp.openings.push([x, y, z]); n++; }   // openings: the bots put the old one there, so they may take it out
  return n;
}
module.exports = { shut, free, adopt, shuts };
