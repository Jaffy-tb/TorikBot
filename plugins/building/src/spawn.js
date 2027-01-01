// Spawnproofing. Works on any box of blocks: a blueprint before it is built, or the real world after.
// Two ways to keep monsters out, and it checks each on its own:
//   blocks: no monster can stand there whatever the light (slabs, glass, carpet, things in the way)
//   light:  the block light is high enough (vanilla monsters need block light 0; the default asks
//           for 9, which also keeps patrols out and lets crops grow)
// Sky light never counts: it is gone at night.
const { DIRS } = require("./blocks");
const SIDES = Object.entries(DIRS);

// grid: { sx, sy, sz, d(x,y,z) -> facts of the block, or null for "unknown/any" }
function flood(grid) {
  const { sx, sy, sz } = grid, n = sx * sy * sz, light = new Uint8Array(n), at = (x, y, z) => x + sx * (z + sz * y);
  const buckets = Array.from({ length: 16 }, () => []);
  for (let y = 0; y < sy; y++) for (let z = 0; z < sz; z++) for (let x = 0; x < sx; x++) { const d = grid.d(x, y, z); if (d?.light) { light[at(x, y, z)] = d.light; buckets[d.light].push(x, y, z); } }
  spread(grid, light, buckets);
  return light;
}
function spread(grid, light, buckets) {
  const { sx, sy, sz } = grid, at = (x, y, z) => x + sx * (z + sz * y);
  for (let L = 15; L > 1; L--) {
    const q = buckets[L];
    for (let i = 0; i < q.length; i += 3) {
      const x = q[i], y = q[i + 1], z = q[i + 2]; if (light[at(x, y, z)] !== L) continue;
      const from = grid.d(x, y, z);
      for (const [, [dx, dy, dz]] of SIDES) {
        const a = x + dx, b = y + dy, c = z + dz; if (a < 0 || b < 0 || c < 0 || a >= sx || b >= sy || c >= sz) continue;
        const d = grid.d(a, b, c);
        if (dy ? (d?.shutV || (from?.shutV && !from.light)) : (d?.shutH || (from?.shutH && !from.light))) continue;
        const v = L - (d ? d.dim : 1), j = at(a, b, c); if (v <= light[j] || v < 1) continue;
        light[j] = v; buckets[v].push(a, b, c);
      }
    }
  }
}
// Cells a monster could appear in when it is dark: [[x, y, z]].
function openCells(grid) {
  const out = [];
  for (let y = 1; y < grid.sy; y++) for (let z = 0; z < grid.sz; z++) for (let x = 0; x < grid.sx; x++) {
    const d = grid.d(x, y, z); if (!d || !d.spawn.space) continue;
    if (grid.d(x, y - 1, z)?.spawn.floor) out.push([x, y, z]);
  }
  return out;
}
const isDark = (bp, x, y, z) => bp.dark.some(b => x >= b.x1 && x <= b.x2 && y >= b.y1 && y <= b.y2 && z >= b.z1 && z <= b.z2);

function gridOf(bp, facts) {
  const per = bp.palette.map(p => p ? facts.of(p.name, clean(p.props)) : null);
  return { sx: bp.sx, sy: bp.sy, sz: bp.sz, per, d: (x, y, z) => per[bp.cells[bp.at(x, y, z)]] };
}
const clean = props => { if (props.flow === undefined) return props; const { flow, ...rest } = props; return rest; };

// What is wrong with a blueprint. ways: { blocks, light } (what the owner asked for).
// Returns { open: cells monsters can stand in, dim: those with too little light, thirsty: cells
// that need more light to grow, unsafe: the ones that break a chosen way }.
function check(bp, facts, { blocks = true, light = true, minLight = 9 } = {}) {
  const grid = gridOf(bp, facts), lit = flood(grid), at = bp.at.bind(bp);
  const open = openCells(grid).filter(([x, y, z]) => !isDark(bp, x, y, z)), dim = open.filter(c => lit[at(...c)] < minLight);
  const thirsty = [...bp.bright].filter(([i, need]) => lit[i] < need).map(([i]) => { const p = bp.xyz(i); return [p.x, p.y, p.z]; });
  // Bare soil a farm can't do without (where a pumpkin grows, under sugar cane) is kept safe by light.
  const soil = ([x, y, z]) => bp.bright.has(at(x, y, z)) && lit[at(x, y, z)] >= bp.bright.get(at(x, y, z));
  const unsafe = blocks ? open.filter(c => !soil(c)) : light ? dim : [];
  return { open, dim, thirsty, unsafe, light: lit };
}

// Makes a blueprint safe: lights where they are asked for, then a slab on every spot that is still open.
// lamp: the light to hang or stand; ceiling: the one set into the ceiling where no lamp fits (null: none).
// slab: null for no slabs; floors: false lights only spots a mob can stand on, not every floor.
function proof(bp, facts, { blocks = true, light = true, minLight = 9, lamp = "torch", ceiling = "glowstone", slab = "smooth_stone_slab", floors = true } = {}) {
  const at = bp.at.bind(bp);
  // 1. Slabs (and nothing else) on open spots nobody has to walk through: tops of furniture, ledges.
  const capped = [];
  const cap = cells => { for (const [x, y, z] of cells) if (!bp.reserved.has(at(x, y, z)) && bp.isAir(x, y, z)) { bp.set(x, y, z, slab, { type: "bottom" }); capped.push([x, y, z]); } };
  if (blocks) cap(check(bp, facts, { blocks }).open);
  // 2. Lights.
  const wants = () => {
    const c = check(bp, facts, { blocks, light, minLight }), list = new Map();
    for (const p of c.thirsty) list.set(at(...p), bp.bright.get(at(...p)));
    // Asked for light too: every inside spot a player or mob could stand, slab floors as well.
    if (light) { if (floors) for (const p of standing(bp, facts)) if (c.light[at(...p)] < minLight) list.set(at(...p), Math.max(minLight, list.get(at(...p)) || 0)); for (const p of c.dim) list.set(at(...p), minLight); }
    return list;
  };
  let want = wants(), lights = 0;
  for (const kind of [lamp, ceiling]) {
    if (!want.size) break; if (!kind) continue;
    lights += place(bp, facts, want, kind);
    want = wants();
  }
  // 3. Closed-off dark holes no light reaches: fill them with a slab.
  if (!blocks && light && slab) cap(check(bp, facts, { blocks, light, minLight }).dim);
  const c = check(bp, facts, { blocks, light, minLight }), left = light ? wants() : new Map();
  return { lights, capped: capped.length, unsafe: c.unsafe, thirsty: c.thirsty, dim: [...left.keys()].map(i => bp.xyz(i)) };
}
// Where an enderman could teleport to indoors: on top of anything solid with three free blocks above it
// (it is 2.9 tall), whatever the light. Roofs don't count: from there it still can't get in.
// -> [[x, y, z]], y the first free block
function landings(bp, facts) {
  const grid = gridOf(bp, facts), out = [], free = (x, y, z) => { const d = grid.d(x, y, z); return d && d.empty && !d.fluid; };
  for (let z = 0; z < bp.sz; z++) for (let x = 0; x < bp.sx; x++) {
    let roof = false;
    for (let y = bp.sy - 1; y > 0; y--) {
      if (roof && !isDark(bp, x, y, z) && free(x, y, z) && free(x, y + 1, z) && free(x, y + 2, z)) { const f = grid.d(x, y - 1, z); if (f && !f.empty && !f.fluid) out.push([x, y, z]); }
      const d = grid.d(x, y, z); if (d && !d.empty) roof = true;
    }
  }
  return out;
}
// Rooms that have to be higher get glass over the heads there: it lets the light through and nothing
// spawns on it. Not where the design needs the air, nor beside a cactus (that would break it).
function lower(bp, facts, glass) {
  const at = bp.at.bind(bp), cactus = (x, y, z) => [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([a, b]) => [0, -1, -2].some(d => bp.inside(x + a, y + d, z + b) && bp.get(x + a, y + d, z + b)?.name === "cactus"));
  let n = 0;
  for (let k = 0; k < 12; k++) {
    let more = 0;
    for (const [x, y, z] of landings(bp, facts).sort((a, b) => a[1] - b[1])) {
      const g = y + 2; if (!bp.isAir(x, g, z) || !bp.isAir(x, g - 1, z) && facts.of(bp.get(x, g - 1, z).name)?.empty === false || bp.reserved.has(at(x, g, z)) || cactus(x, g, z)) continue;
      bp.set(x, g, z, glass); if (bp.group) bp.group[at(x, g, z)] = bp.group[at(x, y - 1, z)]; more++;
    }
    n += more; if (!more) break;
  }
  return n;
}
// Air cells with a floor (anything with a shape) under them, inside the build.
function standing(bp, facts) {
  const grid = gridOf(bp, facts), out = [];
  for (const [x, y, z] of eachAir(bp)) if (y > 0 && !isDark(bp, x, y, z) && !roofless(bp, x, y, z)) { const f = grid.d(x, y - 1, z); if (f && !f.empty && !f.fluid) out.push([x, y, z]); }
  return out;
}
function roofless(bp, x, y, z) { for (let k = y + 1; k < bp.sy; k++) if (!bp.isAny(x, k, z) && !bp.isAir(x, k, z)) return false; return true; }
function* eachAir(bp) { for (let i = 0; i < bp.cells.length; i++) if (bp.cells[i] === 1) { const p = bp.xyz(i); yield [p.x, p.y, p.z]; } }

// Greedy: the light that helps the most cells first. A light's reach is worked out once.
function place(bp, facts, want, kind) {
  const grid = gridOf(bp, facts), at = bp.at.bind(bp), torch = /torch$/.test(kind), hanging = /lantern$/.test(kind) && !/sea|jack/.test(kind);
  const power = facts.of(kind)?.light || 14, need = Math.min(...want.values()), reach = power - need, spots = new Map();
  for (const i of want.keys()) {
    const p = bp.xyz(i);
    for (let y = p.y - 2; y <= p.y + reach; y++) for (let z = p.z - reach; z <= p.z + reach; z++) for (let x = p.x - reach; x <= p.x + reach; x++) {
      if (Math.abs(x - p.x) + Math.abs(y - p.y) + Math.abs(z - p.z) > reach || !bp.inside(x, y, z)) continue;
      const j = at(x, y, z); if (spots.has(j)) continue;
      const s = mount(x, y, z); spots.set(j, s);
    }
  }
  function mount(x, y, z) {
    if (torch || hanging) {
      if (!bp.isAir(x, y, z) || bp.reserved.has(at(x, y, z)) || isDark(bp, x, y, z)) return null;
      if (hanging) { const up = y + 1 < bp.sy && grid.d(x, y + 1, z), low = y > 0 && grid.d(x, y - 1, z); return up && !up.fluid && up.sturdy.down && !(bp.late.get(at(x, y + 1, z)) >= 8) && !(low && !low.empty) ? { name: kind, props: { hanging: "true" }, bonus: 0.5 } : null; }
      const wall = kind.replace(/torch$/, "wall_torch");
      for (const [face, [dx, , dz]] of SIDES.slice(2)) {   // a wall torch faces away from its wall
        const d = bp.inside(x - dx, y, z - dz) ? grid.d(x - dx, y, z - dz) : null;
        if (d && d.sturdy[face] && !(bp.late.get(at(x - dx, y, z - dz)) >= 8) && !d.interactive && !/piston|observer/.test(d.name)) {   // not on what gets closed last
          const low = y > 0 ? grid.d(x, y - 1, z) : null; return { name: wall, props: { facing: face }, bonus: low && low.empty ? 0.5 : 0.2 }; }
      }
      const f = y > 0 ? grid.d(x, y - 1, z) : null;
      return f && f.sturdy.up && (!(bp.late.get(at(x, y - 1, z)) >= 8) || roofless(bp, x, y, z)) && !f.interactive && !/piston|observer|farmland|sand/.test(f.name) ? { name: kind, props: {}, bonus: 0 } : null;
    }
    // Set into the ceiling: a solid block with air under it and nothing of the build above.
    if (y < 2 || bp.isAir(x, y, z) || bp.isAny(x, y, z) || !bp.isAir(x, y - 1, z) || !(bp.isAny(x, y + 1, z) || bp.isAir(x, y + 1, z))) return null;
    const d = grid.d(x, y, z); return d && !d.fluid && !d.interactive && !d.empty ? { name: kind, props: {}, bonus: 0 } : null;
  }
  const helps = (j, s) => {   // which wanted cells would this light reach well enough
    if (s.cells) return s.cells;
    const p = bp.xyz(j), seen = new Map([[j, power]]), q = [[p.x, p.y, p.z, power]], out = [];
    for (let k = 0; k < q.length; k++) {
      const [x, y, z, L] = q[k]; if (seen.get(at(x, y, z)) !== L) continue;
      const w = want.get(at(x, y, z)); if (w !== undefined && L >= w) out.push(at(x, y, z));
      if (L <= need) continue;
      const from = k ? grid.d(x, y, z) : null;
      for (const [, [dx, dy, dz]] of SIDES) {
        const a = x + dx, b = y + dy, c = z + dz; if (!bp.inside(a, b, c)) continue;
        const d = grid.d(a, b, c); if (dy ? d?.shutV || from?.shutV : d?.shutH || from?.shutH) continue;
        const v = L - (d ? d.dim : 1), i = at(a, b, c); if (v < need || v <= (seen.get(i) || 0)) continue;
        seen.set(i, v); q.push([a, b, c, v]);
      }
    }
    return s.cells = out;
  };
  let n = 0; const list = [...spots].filter(([, s]) => s);
  while (want.size && n < 5000) {
    let best = null, top = 0;
    for (const [j, s] of list) { if (s.used) continue; let k = 0; for (const c of helps(j, s)) if (want.has(c)) k++; if (k && k + s.bonus > top) { top = k + s.bonus; best = [j, s]; } }
    if (!best) break;
    const [j, s] = best; s.used = true;
    const p = bp.xyz(j); bp.set(p.x, p.y, p.z, s.name, s.props); n++;
    for (const c of s.cells) want.delete(c); want.delete(j);
  }
  return n;
}
module.exports = { flood, openCells, check, proof, gridOf, standing, landings, lower };
