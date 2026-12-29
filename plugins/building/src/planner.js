// Turns the owner's list of rooms into one base: rooms apart from each other, joined by closed
// tunnels to one main tunnel. Works the same in the sky, underground and on the ground.
const { Blueprint } = require("./blueprint");
const { ROOMS, FL, roof, num } = require("./rooms");
const { facts, itemFor } = require("./blocks");
const spawn = require("./spawn");
const bad = msg => Object.assign(new Error(msg), { status: 400 });

const DEFAULTS = Object.freeze({
  site: "sky",                  // sky | underground | ground
  rooms: [],                    // [{ type, options }]
  wall: "cobbled_deepslate", tunnel: "glass", wood: "oak",
  proof: "both",                // blocks | light | both
  minLight: 9, lamp: "torch",
  gap: 4,                       // blocks between rooms, and from a room to the main tunnel
  tunnelWidth: 3,               // inside width of the tunnels: 1 or 3
  entrance: "iron_door"         // iron_door | open | closed
});
const LAMPS = ["torch", "soul_torch", "lantern", "glowstone", "sea_lantern", "shroomlight", "ochre_froglight", "verdant_froglight", "pearlescent_froglight"];
const slabOf = (wall, reg) => [`${wall}_slab`, `${wall.replace(/s$/, "")}_slab`, `${wall.replace(/_planks$|_block$/, "")}_slab`].find(n => reg.blocksByName[n]) || "smooth_stone_slab";
// Blocks a wall can be made of: whole, solid, nothing that falls, melts or does something.
function wallOk(name, reg) {
  const f = facts(reg), d = f.of(name); if (!d) return false;
  return !!itemFor(name, reg) && d.full && !d.interactive && !/sand$|gravel|concrete_powder|tnt|ice$|leaves$|redstone|observer|piston|spawner|sponge|slime|honey|magma|command|jigsaw|structure|infested|sculk|_ore$|shulker|coral|budding|test_/.test(name);
}

function validate(input = {}, base = DEFAULTS, reg) {
  const c = { ...DEFAULTS, ...base }, has = k => input[k] !== undefined;
  if (has("rooms")) {
    if (!Array.isArray(input.rooms) || input.rooms.length > 40) throw bad("A base has up to 40 rooms");
    c.rooms = input.rooms.map(r => { if (!Object.hasOwn(ROOMS, r?.type)) throw bad(`Unknown room "${r?.type}"`); return { type: r.type, options: cleanOptions(r.type, r.options || {}) }; });
  }
  if (has("site")) { if (!["sky", "underground", "ground"].includes(input.site)) throw bad("Build in the sky, underground or on the ground"); c.site = input.site; }
  for (const k of ["wall", "tunnel"]) if (has(k)) { const n = String(input[k]).trim().toLowerCase().replace(/^minecraft:/, "").replace(/\s+/g, "_"); if (!wallOk(n, reg)) throw bad(`"${input[k]}" isn't a block walls can be made of`); c[k] = n; }
  if (has("wood")) { const n = String(input.wood); if (!reg.blocksByName[`${n}_fence`]) throw bad(`Unknown wood "${n}"`); c.wood = n; }
  if (has("proof")) { if (!["blocks", "light", "both"].includes(input.proof)) throw bad("Spawnproof with blocks, light or both"); c.proof = input.proof; }
  if (has("lamp")) { if (!LAMPS.includes(input.lamp)) throw bad("Unknown light"); c.lamp = input.lamp; }
  if (has("entrance")) { if (!["iron_door", "open", "closed"].includes(input.entrance)) throw bad("Unknown entrance"); c.entrance = input.entrance; }
  if (has("minLight")) c.minLight = num(input.minLight, 1, 12, 9);
  if (has("gap")) c.gap = num(input.gap, 2, 24, 4);
  if (has("tunnelWidth")) c.tunnelWidth = Number(input.tunnelWidth) === 1 ? 1 : 3;
  return c;
}
function cleanOptions(type, o) {
  const out = {};
  for (const d of ROOMS[type].options) {
    const v = o[d.key]; if (v === undefined) { out[d.key] = d.def; continue; }
    if (d.type === "number") out[d.key] = num(v, d.min, d.max, d.def);
    else if (d.type === "check") out[d.key] = !!v;
    else if (d.type === "select") out[d.key] = d.choices.includes(v) ? v : d.def;
    else { const list = (Array.isArray(v) ? v : [v]).filter(x => d.choices.includes(x)); out[d.key] = list.length ? list : d.def; }
  }
  return out;
}
function styleOf(c, reg) {
  return { wall: c.wall, slab: slabOf(c.wall, reg), glass: "glass", fence: `${c.wood}_fence`, gate: `${c.wood}_fence_gate`, blocks: c.proof !== "light" };
}
// A straight piece of tunnel: shell first (only where nothing is yet), then its inside is opened.
function tunnel(bp, style, wallBlock, a, b, half, group, inner) {
  const alongX = a.z === b.z, x1 = Math.min(a.x, b.x) - (alongX ? 0 : half), x2 = Math.max(a.x, b.x) + (alongX ? 0 : half), z1 = Math.min(a.z, b.z) - (alongX ? half : 0), z2 = Math.max(a.z, b.z) + (alongX ? half : 0);
  const ox1 = x1 - 1, ox2 = x2 + 1, oz1 = z1 - 1, oz2 = z2 + 1, put = (x, y, z, n, p, force) => { if (!bp.inside(x, y, z)) return; const i = bp.at(x, y, z); if (!force && bp.cells[i]) return; bp.cells[i] = bp.code(n, p); bp.group[i] = group; };
  // The floor's edge is a whole block; the walls stand on it.
  for (let x = ox1; x <= ox2; x++) for (let z = oz1; z <= oz2; z++) {
    const edge = x === ox1 || x === ox2 || z === oz1 || z === oz2;
    if (edge) { put(x, FL, z, style.wall, {}); put(x, FL + 1, z, wallBlock, {}); put(x, FL + 2, z, wallBlock, {}); put(x, FL + 3, z, wallBlock, {}); }
    if (/glass/.test(wallBlock)) put(x, FL + 4, z, wallBlock, {}); else style.blocks ? put(x, FL + 4, z, style.slab, { type: "bottom" }) : put(x, FL + 4, z, style.wall, {});
  }
  inner.push({ x1, x2, z1, z2, group });
}

function build(input, reg) {
  const c = validate(input, DEFAULTS, reg); if (!c.rooms.length) throw bad("Add at least one room first");
  const style = styleOf(c, reg), half = (c.tunnelWidth - 1) / 2, gap = c.gap;
  // Each room goes to the side of the main tunnel that is shorter so far.
  let north = 0, south = 0; const placed = [];
  c.rooms.forEach((r, i) => {
    const bp = ROOMS[r.type].make(style, r.options), up = north <= south, at = up ? north : south;
    const room = up ? withDoor(bp.rotated(2)) : withDoor(bp);
    placed.push({ room, up, x: at, n: i }); if (up) north = at + room.sx + gap; else south = at + room.sx + gap;
  });
  const doors = placed.map(p => p.x + p.room.door.x), from = Math.min(0, ...doors.map(d => d - half - 2)), to = Math.max(...doors.map(d => d + half + 2), 6);
  const depthN = Math.max(0, ...placed.filter(p => p.up).map(p => p.room.sz)), depthS = Math.max(0, ...placed.filter(p => !p.up).map(p => p.room.sz));
  const spineIn = 2 * half + 1, zSpine = depthN + gap + 1 + half, minX = Math.min(from - (c.entrance === "iron_door" ? 2 : 1), ...placed.map(p => p.x)), maxX = Math.max(to + 1, ...placed.map(p => p.x + p.room.sx - 1));
  const height = 1 + Math.max(FL + 5, ...placed.map(p => p.room.sy)), sz = zSpine + half + 1 + gap + depthS + (depthS ? 0 : -gap) + 1;
  const base = new Blueprint(maxX - minX + 1, height, Math.max(sz, zSpine + half + 2)); base.group = new Uint8Array(base.cells.length); base.groups = [];
  const inner = [];
  base.groups.push({ name: "Main tunnel" });
  for (const p of placed) {
    const { room } = p, ox = p.x - minX, oz = p.up ? zSpine - half - 1 - gap - room.sz : zSpine + half + 1 + gap + 1, g = base.groups.length;
    base.groups.push({ name: room.label, notes: room.notes, type: c.rooms[p.n].type });
    room.areas = [{ name: room.label, notes: room.notes, kind: c.rooms[p.n].type, box: { x1: 0, y1: 0, z1: 0, x2: room.sx - 1, y2: room.sy - 1, z2: room.sz - 1 } }];
    room.into(base, ox, 0, oz, { group: g });
    p.door = { x: ox + room.door.x, z: oz + room.door.z, g };
  }
  const spine = { x1: from - minX, x2: to - minX };
  tunnel(base, style, c.tunnel, { x: spine.x1, z: zSpine }, { x: spine.x2, z: zSpine }, half, 0, inner);
  // Side tunnels go from the main tunnel's wall through the room's front wall.
  for (const p of placed) tunnel(base, style, c.tunnel, { x: p.door.x, z: p.up ? p.door.z + 1 : zSpine + half + 1 }, { x: p.door.x, z: p.up ? zSpine - half - 1 : p.door.z - 1 }, half, 0, inner);
  // Open the insides: tunnels, then the doorways in the room walls and in the main tunnel's walls.
  const open = (x1, z1, x2, z2, g) => { for (let x = x1; x <= x2; x++) for (let z = z1; z <= z2; z++) {
    const set = (y, n, props) => { const i = base.at(x, y, z); base.cells[i] = base.code(n, props); base.group[i] = g; };
    style.blocks ? set(FL, style.slab, { type: "bottom" }) : set(FL, style.wall); for (let y = FL + 1; y <= FL + 3; y++) set(y, "air");
  } };
  for (const t of inner) open(t.x1, t.z1, t.x2, t.z2, 0);
  for (const p of placed) { // doorway: as wide as the tunnel where the room allows it, 3 high at most
    open(p.door.x - half, p.door.z, p.door.x + half, p.door.z, p.door.g);
    for (let x = p.door.x - half; x <= p.door.x + half; x++) for (const y of [FL + 1, FL + 2]) base.reserve(x, y, p.door.z);
  }
  entrance(base, style, c, spine, zSpine, half);
  // The air above the roofs belongs to the base too: roofs must be safe to stand on. Underground
  // there is rock on top.
  if (c.site !== "underground") for (let y = base.sy - 1; y > 0; y--) for (let z = 0; z < base.sz; z++) for (let x = 0; x < base.sx; x++) {
    if (base.isAny(x, y, z) && !base.isAny(x, y - 1, z) && !base.isAir(x, y - 1, z)) { base.cells[base.at(x, y, z)] = 1; base.group[base.at(x, y, z)] = base.group[base.at(x, y - 1, z)]; }
  }
  // Lights and slabs where they are still needed, then the check.
  const f = facts(reg), way = { blocks: c.proof !== "light", light: c.proof !== "blocks", minLight: c.minLight };
  const ceiling = LAMPS.indexOf(c.lamp) > 2 ? c.lamp : "glowstone";
  for (let y = FL + 1; y <= FL + 2; y++) for (let x = spine.x1; x <= spine.x2; x++) base.reserve(x, y, zSpine);
  base.report = spawn.proof(base, f, { ...way, lamp: c.lamp, ceiling, slab: style.slab });
  base.way = way; base.label = "Base";
  for (const i of base.cells.keys()) if (base.cells[i] > 1 && !base.group[i]) base.group[i] = 0;
  return base;
}
const withDoor = bp => bp;
function entrance(bp, style, c, spine, z, half) {
  const x = spine.x1 - 1;
  bp.lateFill(x, FL + 1, z, x, FL + 2, z, 9); bp.entrance = { x, y: FL + 1, z };   // the way in stays open until everything else is built
  if (c.entrance === "closed") return;
  bp.set(x, FL, z, style.glass);   // nothing can appear on glass, not even in a doorway
  if (c.entrance === "open") { bp.set(x, FL, z, ...(style.blocks ? [style.slab, { type: "bottom" }] : [style.wall])); bp.set(x, FL + 1, z, "air").set(x, FL + 2, z, "air"); }
  else {
    bp.set(x, FL + 1, z, "iron_door", { facing: "east", half: "lower", hinge: "left", open: "false" }); bp.set(x, FL + 2, z, "iron_door", { facing: "east", half: "upper", hinge: "left", open: "false" });
    const side = z + 1; for (const y of [FL + 1, FL + 2]) bp.set(x, y, side, style.wall);
    if (half) bp.set(x + 1, FL + 2, side, "stone_button", { face: "wall", facing: "east" });
    else { bp.set(x, FL + 3, z, style.wall); bp.set(x + 1, FL + 2, z + 1, style.wall); bp.set(x + 1, FL + 2, z, "stone_button", { face: "wall", facing: "north" }); }
    if (x > 0) bp.set(x - 1, FL + 2, side, "stone_button", { face: "wall", facing: "west" });
  }
}
module.exports = { build, validate, DEFAULTS, LAMPS, wallOk, slabOf, styleOf };
