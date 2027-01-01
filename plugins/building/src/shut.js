// Cells of a layered design that nobody gets at any more once it stands: between two floors with one block of room, say.
// A helper block left in there could only go by opening the build again, so the bots do without helper blocks there.
const place = require("./place");
const NEVER = /^(cobweb|wither_rose|sweet_berry_bush|fire|soul_fire|powder_snow)$/;   // nowhere for a bot to stand
const M = 6;   // open air to count on all round the design
const ENOUGH = 4;   // one odd spot to see it from is as good as none

function create(bp, facts, reach) {
  let open = null; const cache = new Map(), nx = bp.sx + M * 2, ny = bp.sy + M * 2, nz = bp.sz + M * 2, air = facts.of("air", {}), of = new Map();
  const id = (x, y, z) => x < -M || y < -M || z < -M || x >= bp.sx + M || y >= bp.sy + M || z >= bp.sz + M ? -1 : (x + M) + nx * ((z + M) + nz * (y + M));
  const at = (x, y, z) => { if (x < 0 || y < 0 || z < 0 || x >= bp.sx || y >= bp.sy || z >= bp.sz) return air; const c = bp.cells[bp.at(x, y, z)]; if (!c) return air; if (!of.has(c)) { const w = bp.palette[c]; of.set(c, facts.of(w.name, w.props || {}) || air); } return of.get(c); };
  // Where a player can be in the finished build, coming from outside.
  function flood() {
    open = new Uint8Array(nx * ny * nz); const pass = d => d.boxes.length === 0 && !d.fluid && !NEVER.test(d.name), free = (x, y, z) => pass(at(x, y, z)) && pass(at(x, y + 1, z)), q = [[-M, -M, -M]]; open[0] = 1;
    for (let n = 0; n < q.length; n++) { const [x, y, z] = q[n]; for (const [a, b, c] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) { const k = id(x + a, y + b, z + c); if (k >= 0 && !open[k] && free(x + a, y + b, z + c)) { open[k] = 1; q.push([x + a, y + b, z + c]); } } }
  }
  // Can a block at this cell be dug from anywhere outside or in the rooms of the finished build?
  return function shut(x, y, z) {
    if (x < 0 || y < 0 || z < 0 || x >= bp.sx || y >= bp.sy || z >= bp.sz) return false; const key = bp.at(x, y, z); if (cache.has(key)) return cache.get(key); if (!open) flood();
    const full = facts.of("stone", {}), see = (a, b, c) => a === x && b === y && c === z ? full : at(a, b, c), r = Math.ceil(reach); let spots = 0;
    for (let b = y - r - 2; b <= y + r && spots < ENOUGH; b++) for (let a = x - r; a <= x + r && spots < ENOUGH; a++) for (let c = z - r; c <= z + r && spots < ENOUGH; c++) { const k = id(a, b, c); if (k < 0 || !open[k] || Math.hypot(a - x, b + 1.62 - y - 0.5, c - z) > reach + 0.9) continue; if ([[0, 0], [0.15, 0.15], [-0.15, -0.15], [0.15, -0.15], [-0.15, 0.15]].every(([i, j]) => place.sight(see, [a + 0.5 + i, b, c + 0.5 + j], [x, y, z], { reach }))) spots++; }
    cache.set(key, spots < ENOUGH); return spots < ENOUGH;
  };
}
module.exports = { create };
