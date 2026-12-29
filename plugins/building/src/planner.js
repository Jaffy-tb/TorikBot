// Turns the owner's list of rooms into one base: rooms apart from each other, joined by closed
// tunnels to one main tunnel. Works the same in the sky, underground and on the ground.
const { Blueprint } = require("./blueprint");
const { ROOMS, FL, roof, num } = require("./rooms");
const { facts, itemFor } = require("./blocks");
const spawn = require("./spawn");
const bad = msg => Object.assign(new Error(msg), { status: 400 });

const DEFAULTS = Object.freeze({
  site: "sky",                  // sky | underground | ground | end (like sky, or on an island in the End)
  rooms: [],                    // [{ type, options }]
  wall: "cobbled_deepslate", tunnel: "glass", wood: "oak",
  proof: "both",                // blocks | light | both
  minLight: 9, lamp: "torch",
  compact: true,                // big rooms in the middle, small ones around them
  villagers: 15,                // at most this many in any chunk, all rooms together
  loaded: 8,                    // chunks around a player that stay loaded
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
  if (base !== DEFAULTS && base.rooms?.length && base.compact === undefined) c.compact = false;   // planned before 1.1.0: rooms stay where they are
  if (has("compact")) c.compact = !!input.compact;
  if (has("villagers")) c.villagers = num(input.villagers, 2, 200, 15);
  if (has("loaded")) c.loaded = num(input.loaded, 2, 32, 8);
  if (has("rooms")) {
    if (!Array.isArray(input.rooms) || input.rooms.length > 40) throw bad("A base has up to 40 rooms");
    c.rooms = input.rooms.map(r => { if (!Object.hasOwn(ROOMS, r?.type)) throw bad(`Unknown room "${r?.type}"`); return { type: r.type, options: cleanOptions(r.type, r.options || {}) }; });
  }
  if (has("site")) { if (!["sky", "underground", "ground", "end"].includes(input.site)) throw bad("Build in the sky, underground, on the ground or in the End"); c.site = input.site; }
  for (const k of ["wall", "tunnel"]) if (has(k)) { const n = String(input[k]).trim().toLowerCase().replace(/^minecraft:/, "").replace(/\s+/g, "_"); if (!wallOk(n, reg)) throw bad(`"${input[k]}" isn't a block walls can be made of`); c[k] = n; }
  // In the End walls and tunnels are one material, unless somebody picks another: less to bring.
  if (c.site === "end" && base.site !== "end" && c.tunnel === DEFAULTS.tunnel) c.tunnel = c.wall;
  if (has("wood")) { const n = String(input.wood); if (!reg.blocksByName[`${n}_fence`]) throw bad(`Unknown wood "${n}"`); c.wood = n; }
  if (has("proof")) { if (!["blocks", "light", "both"].includes(input.proof)) throw bad("Spawnproof with blocks, light or both"); c.proof = input.proof; }
  if (c.site === "end" && c.proof === "light") c.proof = "both";   // always night there: whole floors would be open to endermen until every light burns
  if (has("lamp")) { if (!LAMPS.includes(input.lamp)) throw bad("Unknown light"); c.lamp = input.lamp; }
  if (has("entrance")) { if (!["iron_door", "open", "closed"].includes(input.entrance)) throw bad("Unknown entrance"); c.entrance = input.entrance; }
  if (has("minLight")) c.minLight = num(input.minLight, 1, 12, 9);
  if (has("gap")) c.gap = num(input.gap, 2, 24, 4);
  if (has("tunnelWidth")) c.tunnelWidth = Number(input.tunnelWidth) === 1 ? 1 : 3;
  for (const r of c.rooms) {
    const R = ROOMS[r.type]; if (R.only && c.site !== R.only) throw bad(`${R.label}: that only works in the End. Set "Where" to the End first`);
    if (R.not === c.site) throw bad(`${R.label}: ${R.why}`);
  }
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
  return { wall: c.wall, slab: slabOf(c.wall, reg), glass: "glass", fence: `${c.wood}_fence`, gate: `${c.wood}_fence_gate`, wood: c.wood, rim: [`${c.wall}_wall`, `${c.wall.replace(/s$/, "")}_wall`].find(n => reg.blocksByName[n]) || `${c.wood}_fence`, blocks: c.proof !== "light", low: c.site === "end" };
}
// A straight piece of tunnel: shell first (only where nothing is yet), then its inside is opened.
function tunnel(bp, style, wallBlock, a, b, half, group, inner) {
  const alongX = a.z === b.z, x1 = Math.min(a.x, b.x) - (alongX ? 0 : half), x2 = Math.max(a.x, b.x) + (alongX ? 0 : half), z1 = Math.min(a.z, b.z) - (alongX ? half : 0), z2 = Math.max(a.z, b.z) + (alongX ? half : 0);
  const ox1 = x1 - 1, ox2 = x2 + 1, oz1 = z1 - 1, oz2 = z2 + 1, put = (x, y, z, n, p, force) => { if (!bp.inside(x, y, z)) return; const i = bp.at(x, y, z); if (!force && bp.cells[i]) return; bp.cells[i] = bp.code(n, p); bp.group[i] = group; };
  // The floor's edge is a whole block; the walls stand on it.
  for (let x = ox1; x <= ox2; x++) for (let z = oz1; z <= oz2; z++) {
    const edge = x === ox1 || x === ox2 || z === oz1 || z === oz2;
    if (edge) { put(x, FL, z, style.wall, {}); put(x, FL + 1, z, wallBlock, {}); put(x, FL + 2, z, wallBlock, {}); if (!style.low) put(x, FL + 3, z, wallBlock, {}); }
    const top = style.low ? FL + 3 : FL + 4;   // two high in the End, where three let an enderman in
    if (/glass/.test(wallBlock)) put(x, top, z, wallBlock, {}); else style.blocks ? put(x, top, z, style.slab, { type: "bottom" }) : put(x, top, z, style.wall, {});
  }
  inner.push({ x1, x2, z1, z2, group });
}

function build(input, reg) {
  const c = validate(input, DEFAULTS, reg); if (!c.rooms.length) throw bad("Add at least one room first");
  const style = styleOf(c, reg), half = (c.tunnelWidth - 1) / 2, gap = c.gap;
  // Each room goes to the side of the main tunnel that is shorter so far. Compact: the rooms that reach
  // out furthest stand in the middle, so that the whole base stays close to one spot.
  const made = c.rooms.map((r, i) => ({ bp: ROOMS[r.type].make(style, r.options), far: Math.max(gap, ROOMS[r.type].apart || 0), n: i }));   // far: stands further from the main tunnel
  let north = 0, south = 0; const placed = [], sides = [[], []];
  for (const m of c.compact ? [...made].sort((a, b) => b.bp.sz + b.far - a.bp.sz - a.far || b.bp.sx - a.bp.sx || a.n - b.n) : made) { const up = north <= south; if (up) north += m.bp.sx + gap; else south += m.bp.sx + gap; sides[up ? 0 : 1].push(m); }
  const crowd = [];   // villagers so far, as spots on the ground: never more than c.villagers in any 16 x 16 area
  const full = list => {
    const all = crowd.concat(list), xs = new Set(all.map(p => p[0])), zs = new Set(all.map(p => p[1]));
    for (const x of xs) { const strip = all.filter(p => p[0] >= x && p[0] < x + 16); if (strip.length > c.villagers) for (const z of zs) if (strip.reduce((n, p) => n + (p[1] >= z && p[1] < z + 16), 0) > c.villagers) return true; }
    return false;
  };
  sides.forEach((list, s) => {
    const up = !s; let at = 0; const line = []; if (c.compact) list.forEach((m, k) => k % 2 ? line.unshift(m) : line.push(m)); else line.push(...list);
    for (const m of line) {
      const room = up ? withDoor(m.bp.rotated(2)) : withDoor(m.bp), spots = (m.bp.villagers || []).map(([x, z]) => up ? [m.bp.sx - 1 - x, -(half + 2 + m.far + z)] : [x, half + 2 + m.far + z]);
      for (let k = 0; k < 40 && spots.length && full(spots.map(([x, z]) => [x + at, z])); k++) at++;
      crowd.push(...spots.map(([x, z]) => [x + at, z])); placed.push({ room, up, far: m.far, half: m.far > gap ? 0 : half, x: at, n: m.n }); at += room.sx + gap;
    }
  });
  placed.sort((a, b) => a.n - b.n);
  const doors = placed.map(p => p.x + p.room.door.x), from = Math.min(0, ...doors.map(d => d - half - 2)), to = Math.max(...doors.map(d => d + half + 2), 6);
  const depthN = Math.max(0, ...placed.filter(p => p.up).map(p => p.room.sz + p.far - gap)), depthS = Math.max(0, ...placed.filter(p => !p.up).map(p => p.room.sz + p.far - gap));
  const spineIn = 2 * half + 1, zSpine = depthN + gap + 1 + half, minX = Math.min(from - (c.entrance === "iron_door" ? 2 : 1), ...placed.map(p => p.x)), maxX = Math.max(to + 1, ...placed.map(p => p.x + p.room.sx - 1));
  const height = 1 + Math.max(FL + 5, ...placed.map(p => p.room.sy)), sz = zSpine + half + 1 + gap + depthS + (depthS ? 0 : -gap) + 1;
  const base = new Blueprint(maxX - minX + 1, height, Math.max(sz, zSpine + half + 2)); base.group = new Uint8Array(base.cells.length); base.groups = [];
  const inner = [];
  base.groups.push({ name: "Main tunnel" });
  for (const p of placed) {
    const { room } = p, ox = p.x - minX, oz = p.up ? zSpine - half - 1 - p.far - room.sz : zSpine + half + 1 + p.far + 1, g = base.groups.length;
    base.groups.push({ name: room.label, notes: room.notes, type: c.rooms[p.n].type });
    room.areas = [{ name: room.label, notes: room.notes, kind: c.rooms[p.n].type, box: { x1: 0, y1: 0, z1: 0, x2: room.sx - 1, y2: room.sy - 1, z2: room.sz - 1 } }];
    room.into(base, ox, 0, oz, { group: g });
    p.door = { x: ox + room.door.x, z: oz + room.door.z, g };
  }
  const spine = { x1: from - minX, x2: to - minX };
  tunnel(base, style, c.tunnel, { x: spine.x1, z: zSpine }, { x: spine.x2, z: zSpine }, half, 0, inner);
  // Side tunnels go from the main tunnel's wall through the room's front wall.
  for (const p of placed) tunnel(base, style, c.tunnel, { x: p.door.x, z: p.up ? p.door.z + 1 : zSpine + half + 1 }, { x: p.door.x, z: p.up ? zSpine - half - 1 : p.door.z - 1 }, p.half, 0, inner);
  // Open the insides: tunnels, then the doorways in the room walls and in the main tunnel's walls.
  const open = (x1, z1, x2, z2, g) => { for (let x = x1; x <= x2; x++) for (let z = z1; z <= z2; z++) {
    const set = (y, n, props) => { const i = base.at(x, y, z); base.cells[i] = base.code(n, props); base.group[i] = g; };
    style.blocks ? set(FL, style.slab, { type: "bottom" }) : set(FL, style.wall); for (let y = FL + 1; y <= (style.low ? FL + 2 : FL + 3); y++) set(y, "air");
  } };
  for (const t of inner) open(t.x1, t.z1, t.x2, t.z2, 0);
  for (const p of placed) { // doorway: as wide as the tunnel where the room allows it, 3 high at most
    open(p.door.x - p.half, p.door.z, p.door.x + p.half, p.door.z, p.door.g);
    for (let x = p.door.x - p.half; x <= p.door.x + p.half; x++) for (const y of [FL + 1, FL + 2]) base.reserve(x, y, p.door.z);
  }
  entrance(base, style, c, spine, zSpine, half);
  // The air above the roofs belongs to the base too: roofs must be safe to stand on. Underground
  // there is rock on top.
  if (c.site !== "underground") for (let y = base.sy - 1; y > 0; y--) for (let z = 0; z < base.sz; z++) for (let x = 0; x < base.sx; x++) {
    if (base.isAny(x, y, z) && !base.isAny(x, y - 1, z) && !base.isAir(x, y - 1, z)) { base.cells[base.at(x, y, z)] = 1; base.group[base.at(x, y, z)] = base.group[base.at(x, y - 1, z)]; }
  }
  // Lights and slabs where they are still needed, then the check.
  const f = facts(reg), way = { blocks: c.proof !== "light", light: c.proof !== "blocks", minLight: c.minLight };
  if (c.site === "end") spawn.lower(base, f, style.glass);
  const ceiling = LAMPS.indexOf(c.lamp) > 2 ? c.lamp : c.site === "end" ? null : "glowstone";   // no Nether trip for a base in the End
  for (let y = FL + 1; y <= FL + 2; y++) for (let x = spine.x1; x <= spine.x2; x++) base.reserve(x, y, zSpine);
  base.report = spawn.proof(base, f, { ...way, lamp: c.lamp, ceiling, slab: style.slab });
  if (c.site === "end") base.report.landings = spawn.landings(base, f);
  base.way = way; base.label = "Base"; base.doors = placed.map(p => ({ x: p.door.x, y: FL + 1, z: p.door.z }));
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
// A whole base: every room that makes sense there. The librarian halls have room for all the books a
// librarian can sell, and for as many again that a server adds.
function everything(site) {
  const own = { storage: { length: site === "end" ? 9 : 6 }, crops: { crops: ["wheat"] }, trading: null }, list = ["storage", "librarians", "librarians", "librarians", "breeder", ...Object.keys(ROOMS).filter(t => !["storage", "librarians", "breeder", "trading"].includes(t))];
  return list.filter(t => ROOMS[t].not !== site && (!ROOMS[t].only || ROOMS[t].only === site)).map(type => ({ type, options: own[type] || {} }));
}
module.exports = { everything, build, validate, DEFAULTS, LAMPS, wallOk, slabOf, styleOf };
