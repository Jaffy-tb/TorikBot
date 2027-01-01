// How to place one block so that it ends up exactly as the blueprint has it: which neighbour to
// click, where on its face, which way to look, and whether to sneak. Follows the game's own
// placement rules. Nothing here talks to a server.
const { DIRS, OPP, CW, CCW } = require("./blocks");
const REACH = 4.4, EYE = 1.62, SNEAK_EYE = 1.27;
const FACES = Object.entries(DIRS);
// How many steps a piece of scaffolding at t would be from what carries it. From 7 on it falls down.
function scaffoldDistance(at, [x, y, z]) {
  const low = at(x, y - 1, z); let n = !low ? 7 : low.name === "scaffolding" ? Number(low.props.distance) : low.sturdy.up ? 0 : 7;
  for (const k of H) { const d = at(x + DIRS[k][0], y, z + DIRS[k][2]); if (d?.name === "scaffolding") n = Math.min(n, Number(d.props.distance) + 1); }
  return n;
}
const H = ["north", "south", "west", "east"];

// Which way must the bot look, and which faces may it click, for a block to come out as wanted?
// -> { look: horizontal direction | null, look6: any of six | null, faces: [clicked faces] | null, half: "top"|"bottom"|null, sneak }
function rules(want) {
  const { name, props: p } = want, r = { look: null, look6: null, faces: null, half: null, sneak: false, attach: false };
  const f = p.facing;
  if (/_stairs$/.test(name)) { r.look = f; r.half = p.half || "bottom"; }
  else if (/_slab$/.test(name)) r.half = p.type === "top" ? "top" : "bottom";
  else if (/_trapdoor$/.test(name)) { r.options = [{ faces: [f], half: p.half || "bottom" }, { faces: [p.half === "top" ? "down" : "up"], look: OPP[f] }]; }
  else if (/_wall_(torch|sign|banner|fan|head|skull)$|^(wall_torch|ladder|tripwire_hook)$/.test(name)) { r.faces = [f]; r.attach = true; }
  else if (/torch$|_carpet$|^(rail|.*_rail|redstone_wire|flower_pot|lily_pad)$|_pressure_plate$/.test(name)) { r.faces = ["up"]; r.attach = true; if (/rail$/.test(name)) r.look = /east|west/.test(p.shape || "") ? "east" : null; }
  else if (/lantern$/.test(name) && !/^(jack_o|sea)_/.test(name)) { r.faces = [p.hanging === "true" ? "down" : "up"]; r.attach = true; }
  else if (/_button$|^(lever|grindstone)$/.test(name)) { r.attach = true; if (p.face === "wall") r.faces = [f]; else { r.faces = [p.face === "ceiling" ? "down" : "up"]; r.look = f; } }
  else if (name === "hopper") r.faces = [f === "down" || !f ? null : OPP[f]];
  else if (/^(observer)$/.test(name)) r.look6 = f;
  else if (/^(sticky_)?piston$|^(dispenser|dropper|barrel|command_block)$/.test(name)) r.look6 = f && OPP[f];
  else if (/_door$/.test(name)) { r.look = f; r.faces = ["up"]; }
  else if (/_bed$/.test(name)) { r.look = f; r.faces = ["up"]; }
  else if (/_fence_gate$|^campfire$|^soul_campfire$/.test(name)) r.look = f;
  else if (/^(trapped_|copper_|.*_copper_)?chest$/.test(name)) { r.look = f && OPP[f]; r.chest = true; }
  else if (/anvil$/.test(name)) r.look = null;
  else if (/^(wheat|carrots|potatoes|beetroots|(pumpkin|melon)_stem|nether_wart|sugar_cane|cactus|bamboo(_sapling)?|torchflower_crop|pitcher_crop|sweet_berry_bush|.*_sapling|wither_rose)$/.test(name)) r.faces = ["up"];
  else if (name === "cocoa") { r.look = f; r.faces = [OPP[f]]; }
  else if (p.axis) r.faces = p.axis === "x" ? ["east", "west"] : p.axis === "z" ? ["north", "south"] : ["up", "down"];
  else if (/rod$|_shulker_box$|^shulker_box$|amethyst_(cluster|bud)$/.test(name)) r.faces = f ? [f] : null;
  else if (name === "bell") { r.faces = p.attachment === "ceiling" ? ["down"] : p.attachment === "floor" ? ["up"] : [f ? OPP[f] : null]; r.look = p.attachment === "floor" ? f : null; }
  else if (H.includes(f)) r.look = OPP[f];          // furnaces, lecterns, looms, repeaters, pumpkins...
  if (name === "hopper" && r.faces[0] === null) r.faces = ["up", "down"];
  if (r.faces?.[0] === null) r.faces = null;
  return r;
}
// The direction a player at eye looks in when aiming at a point.
function lookDirs(dx, dy, dz) {
  const ax = Math.abs(dx), az = Math.abs(dz), flat = ax > az ? (dx > 0 ? "east" : "west") : (dz > 0 ? "south" : "north");
  return { flat, six: Math.abs(dy) > Math.max(ax, az) ? (dy > 0 ? "up" : "down") : flat };
}
// A look (yaw, pitch as Mineflayer has them) for a wanted direction when aiming at the point doesn't give it.
const LOOK = { north: [0, 0], south: [Math.PI, 0], west: [Math.PI / 2, 0], east: [-Math.PI / 2, 0], up: [0, 1.5], down: [0, -1.5] };

// Points on the face of a block's shape that can be clicked.
function points(d, face, half) {
  const [nx, ny, nz] = DIRS[face], out = [], boxes = d.boxes.length ? d.boxes : [[0, 0, 0, 1, 1, 1]];
  for (const b of boxes) {
    const mid = (i, t) => b[i] + ((i === 1 ? Math.min(1, b[4]) : b[i + 3]) - b[i]) * t;   // a fence is a block and a half high to walk into, but one block to click on
    for (const [u, v] of [[0.5, 0.5], [0.5, 0.25], [0.5, 0.8], [0.2, 0.5], [0.8, 0.5], [0.15, 0.15], [0.85, 0.85], [0.15, 0.85], [0.85, 0.15]]) {
      const q = ny ? [mid(0, u), ny > 0 ? Math.min(1, b[4]) : b[1], mid(2, v)] : nx ? [nx > 0 ? b[3] : b[0], mid(1, v), mid(2, u)] : [mid(0, u), mid(1, v), nz > 0 ? b[5] : b[2]];
      if (!ny && half && (half === "top") !== (q[1] > 0.5)) continue;
      out.push(q);
    }
  }
  return out;
}
// Does the straight line from a to b meet a block's shape before it gets there? skip: the clicked block.
function clear(at, a, b, skip) {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], cell = a.map(Math.floor), step = d.map(Math.sign), t = [0, 0, 0], dt = [0, 0, 0];
  for (let i = 0; i < 3; i++) { dt[i] = d[i] ? Math.abs(1 / d[i]) : Infinity; t[i] = d[i] ? ((step[i] > 0 ? cell[i] + 1 - a[i] : a[i] - cell[i]) * dt[i]) : Infinity; }
  for (let k = 0; k < 24; k++) {
    const w = at(cell[0], cell[1], cell[2]); if (!w) return false;
    if (w.boxes.length) for (const box of w.boxes) { const h = hit(box, cell, a, d); if (h !== null && h < 0.999) return false; }
    if (cell[0] === skip[0] && cell[1] === skip[1] && cell[2] === skip[2]) return true;
    const i = t[0] < t[1] ? (t[0] < t[2] ? 0 : 2) : (t[1] < t[2] ? 1 : 2); if (t[i] > 1.0001) return true;
    cell[i] += step[i]; t[i] += dt[i];
  }
  return true;
}
function hit(b, c, a, d) {
  let lo = 0, hi = 1;
  for (let i = 0; i < 3; i++) {
    const min = b[i] + c[i] - a[i], max = b[i + 3] + c[i] - a[i];
    if (!d[i]) { if (min > 0 || max < 0) return null; continue; }
    let p = min / d[i], q = max / d[i]; if (p > q) [p, q] = [q, p];
    lo = Math.max(lo, p); hi = Math.min(hi, q); if (lo > hi) return null;
  }
  return lo;
}

// The block a face could be clicked on so that `want` comes out at t: { ref, d }, or null when that face won't do.
function grip(at, r, o, want, t, face) {
  const [nx, ny, nz] = DIRS[face], half = o.half ?? null; if (o.faces && !o.faces.includes(face)) return null;
  if (half && !r.options && ny && (half === "top") !== (ny < 0)) return null;     // a slab or stair clicked from above is a bottom one
  const ref = [t[0] - nx, t[1] - ny, t[2] - nz], d = at(...ref); if (!d || d.air || d.fluid || d.replaceable || d.unknown || /_bed$/.test(d.name) || !d.boxes.length) return null;   // never against a bed: it blows up in the End
  if (/_slab$/.test(want.name) && d.name === want.name && ((d.props.type === "bottom" && face === "up") || (d.props.type === "top" && face === "down"))) return null;  // would turn it into a double slab
  if (r.attach && !(d.sturdy[face] || face === "up" && d.rim && /rail$|^(repeater|comparator)$/.test(want.name) || ((face === "up" || face === "down") && d.post))) return null;
  if (half && !ny && !points(d, face, half).length) return null;     // beside a top slab there is nothing to click for a bottom one
  return { ref, d };
}
// Is there anything it can go against, from wherever? And the cells beside t where a block would do: a top slab needs one at its side.
function ready(at, t, want) { if (want.name === "scaffolding" && scaffoldDistance(at, t) > 6) return false; const r = rules(want); return (r.options || [r]).some(o => FACES.some(([face]) => grip(at, r, o, want, t, face))); }
const against = want => { const r = rules(want); return FACES.filter(([face, [, ny]]) => (r.options || [r]).some(o => !(o.faces && !o.faces.includes(face)) && !(o.half && !r.options && ny && (o.half === "top") !== (ny < 0)))).map(([, [a, b, c]]) => [-a, -b, -c]); };

// The best way to put `want` at t = [x, y, z], standing with the feet at feet = [x, y, z].
// at(x, y, z) -> facts of the block there (null: not loaded). tier 0: the clicked face is in plain
// sight and looking at it gives the right direction. 1: it has to look away while clicking.
// 2, 3: the same, but the face can't be seen from here (the server still takes it).
function plan(at, feet, t, want, wantFacts, { maxTier = 0, partner = null, avoid = null, reach = REACH } = {}) {
  const r = rules(want), poles = want.name === "scaffolding"; let best = null;
  if (poles && scaffoldDistance(at, t) > 6) return null;
  const body = wantFacts.boxes.length > 0 && overlaps(feet, t, Math.min(1, Math.max(...wantFacts.boxes.map(b => b[4])))); if (body) return null;
  for (const o of r.options || [r]) {
    // The second half of a double chest turns the way the first one does, wherever the bot looks.
    const look = partner ? null : o.look ?? null, six = r.look6, half = o.half ?? null;
    for (const [face, [nx, ny, nz]] of FACES) {
      const g = grip(at, r, o, want, t, face); if (!g || avoid?.(g.ref)) continue; const { ref, d } = g;
      const chestBeside = r.chest && ny === 0 && /chest$/.test(d.name) && d.name !== "ender_chest";
      if (partner && !(ref[0] === partner[0] && ref[1] === partner[1] && ref[2] === partner[2])) continue;
      if (!partner && chestBeside) continue;
      const sneak = d.interactive || poles && d.name === "scaffolding" || r.chest && want.name !== "ender_chest";
      const eye = [feet[0], feet[1] + (sneak ? SNEAK_EYE : EYE), feet[2]];
      for (const q of points(d, face, half && ny === 0 ? half : null)) {
        const p = [ref[0] + q[0], ref[1] + q[1], ref[2] + q[2]], v = [p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]], dist = Math.hypot(...v);
        if (dist > reach) continue;
        const seen = -(v[0] * nx + v[1] * ny + v[2] * nz) > 0.02 && clear(at, eye, p, ref), dirs = lookDirs(...v);
        const right = (!look || dirs.flat === look) && (!six || dirs.six === six), tier = (seen ? 0 : 2) + (right ? 0 : 1);
        if (tier > maxTier || (best && (tier > best.tier || (tier === best.tier && dist >= best.dist - 0.01)))) continue;
        best = { ref, face, cursor: q, point: p, sneak, tier, dist, look: right ? null : LOOK[six || look] };
      }
    }
  }
  return best;
}
const overlaps = (feet, t, top = 1) => feet[0] - 0.3 < t[0] + 1 && feet[0] + 0.3 > t[0] && feet[2] - 0.3 < t[2] + 1 && feet[2] + 0.3 > t[2] && feet[1] < t[1] + top - 1e-4 && feet[1] + 1.8 > t[1];
// Can the bot see (and reach) any side of the block at t, to dig it or use something on it?
function sight(at, feet, t, { faces = null, reach = REACH } = {}) {
  const d = at(...t); if (!d) return null; const eye = [feet[0], feet[1] + EYE, feet[2]]; let best = null;
  for (const [face, [nx, ny, nz]] of FACES) {
    if (faces && !faces.includes(face)) continue;
    for (const q of points(d, face, null)) {
      const p = [t[0] + q[0], t[1] + q[1], t[2] + q[2]], v = [p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]], dist = Math.hypot(...v);
      if (dist > reach || -(v[0] * nx + v[1] * ny + v[2] * nz) <= 0.02 || (best && dist >= best.dist) || !clear(at, eye, p, t)) continue;
      best = { face, point: p, cursor: q, dist };
    }
  }
  return best;
}
// The other half of a double chest: [x, y, z].
function partnerOf(want, t) {
  if (!/chest$/.test(want.name) || !["left", "right"].includes(want.props.type)) return null;
  const side = (want.props.type === "left" ? CW : CCW)[want.props.facing], [x, , z] = DIRS[side]; return [t[0] + x, t[1], t[2] + z];
}
// Heights: where the feet are on top of a block at cell (x, y - 1, z), or null when nothing can stand in cell y.
function stand(at, x, y, z) {
  const floor = at(x, y - 1, z), a = at(x, y, z), b = at(x, y + 1, z);
  if (!floor || !a || !b || floor.empty || floor.fluid || a.boxes.some(k => k[4] > 0.2) || b.boxes.length || a.fluid || b.fluid) return null;
  // An open trapdoor is a thin edge beside a hole: the pad of an enderman grinder is full of them, and a bot on its way over it fell in (test, 2026-12-31).
  if (/_trapdoor$/.test(floor.name) && String(floor.props?.open) === "true") return null;
  if (floor.top > 1.01 || /^(cactus|magma_block|campfire|soul_campfire|sweet_berry_bush|fire|soul_fire|powder_snow|composter|(water_|lava_|powder_snow_)?cauldron)$/.test(floor.name) || /^(cactus|sweet_berry_bush|fire|soul_fire|powder_snow|cobweb|wither_rose)$/.test(a.name)) return null;
  return [x + 0.5, y - 1 + floor.top, z + 0.5];
}
module.exports = { scaffoldDistance, ready, against, plan, rules, sight, partnerOf, stand, clear, lookDirs, overlaps, REACH, EYE };
