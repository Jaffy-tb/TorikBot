// Turns the owner's list of rooms into one base: rooms apart from each other, joined by closed
// tunnels to one main tunnel. Works the same in the sky, underground and on the ground.
const { Blueprint, spots } = require("./blueprint");
const { ROOMS, FL, roof, num } = require("./rooms");
const { facts, itemFor } = require("./blocks");
const spawn = require("./spawn"), floors = require("./floors"), lids = require("./lids");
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
  entrance: "iron_door",        // iron_door | open | closed
  floors: 4,                    // rooms on so many floors around the storage room; 0: all on one floor along one long tunnel
  grow: "up",                   // with floors: up from the storage room, which is on the lowest one, or both: above and below it
  chunks: 8                     // with floors: no room lies further from the storage room than this (the Enderman grinder may)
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
  if (base !== DEFAULTS && base.rooms?.length && base.floors === undefined) c.floors = 0;     // planned before there were floors
  if (has("floors")) c.floors = num(input.floors, 0, 8, 4);
  if (has("grow")) { if (!["up", "both"].includes(input.grow)) throw bad("Build up from the storage room, or above and below it"); c.grow = input.grow; }
  if (has("chunks")) c.chunks = num(input.chunks, 1, 16, 8);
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
  if (c.floors && c.proof === "light") c.proof = "both";           // the hollows between the floors stay dark, so they have to be blocks nothing spawns on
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
    const v = o[d.key]; if (v === undefined) { out[d.key] = d.old !== undefined && ROOMS[type].options.every(x => x === d || x.added || o[x.key] !== undefined) ? d.old : d.def; continue; }   // old: a plan from before there was a choice keeps what it had. added: an option that came later still, which those plans don't have either
    if (d.type === "number") out[d.key] = num(v, d.min, d.max, d.def);
    else if (d.type === "check") out[d.key] = !!v;
    else if (d.type === "select") out[d.key] = d.choices.includes(v) ? v : d.def;
    else { const list = (Array.isArray(v) ? v : [v]).filter(x => d.choices.includes(x)); out[d.key] = list.length ? list : d.def; }
  }
  return out;
}
function styleOf(c, reg) {
  return { wall: c.wall, slab: slabOf(c.wall, reg), glass: "glass", fence: `${c.wood}_fence`, gate: `${c.wood}_fence_gate`, wood: c.wood, rim: [`${c.wall}_wall`, `${c.wall.replace(/s$/, "")}_wall`].find(n => reg.blocksByName[n]) || `${c.wood}_fence`, blocks: c.proof !== "light", low: c.site === "end" || c.floors > 0 };
}
// A straight piece of tunnel: shell first (only where nothing is yet), then its inside is opened.
// dy: how much higher than the lowest floor.
function tunnel(bp, style, wallBlock, a, b, half, group, inner, dy = 0) {
  const alongX = a.z === b.z, x1 = Math.min(a.x, b.x) - (alongX ? 0 : half), x2 = Math.max(a.x, b.x) + (alongX ? 0 : half), z1 = Math.min(a.z, b.z) - (alongX ? half : 0), z2 = Math.max(a.z, b.z) + (alongX ? half : 0);
  const ox1 = x1 - 1, ox2 = x2 + 1, oz1 = z1 - 1, oz2 = z2 + 1, put = (x, y, z, n, p, force) => { if (!bp.inside(x, y, z)) return; const i = bp.at(x, y, z); if (!force && bp.cells[i]) return; bp.cells[i] = bp.code(n, p); bp.group[i] = group; };
  // The floor's edge is a whole block; the walls stand on it.
  for (let x = ox1; x <= ox2; x++) for (let z = oz1; z <= oz2; z++) {
    const edge = x === ox1 || x === ox2 || z === oz1 || z === oz2;
    if (edge) { put(x, FL + dy, z, style.wall, {}); put(x, FL + dy + 1, z, wallBlock, {}); put(x, FL + dy + 2, z, wallBlock, {}); if (!style.low) put(x, FL + dy + 3, z, wallBlock, {}); }
    const top = dy + (style.low ? FL + 3 : FL + 4);   // two high in the End, where three let an enderman in
    if (/glass/.test(wallBlock)) put(x, top, z, wallBlock, {}); else style.blocks ? put(x, top, z, style.slab, { type: "bottom" }) : put(x, top, z, style.wall, {});
  }
  inner.push({ x1, x2, z1, z2, group, dy });
}

function build(input, reg) {
  const c = validate({ ...input, floors: input.floors ?? 0 }, DEFAULTS, reg); if (!c.rooms.length) throw bad("Add at least one room first");
  if (c.floors) return stacked(c, reg);   // a plan that says nothing about floors is from before them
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
    room.areas = [areaOf(room, c.rooms[p.n].type)];
    room.into(base, ox, 0, oz, { group: g });
    p.door = { x: ox + room.door.x, z: oz + room.door.z, g };
  }
  const spine = { x1: from - minX, x2: to - minX };
  tunnel(base, style, c.tunnel, { x: spine.x1, z: zSpine }, { x: spine.x2, z: zSpine }, half, 0, inner);
  // Side tunnels go from the main tunnel's wall through the room's front wall.
  for (const p of placed) tunnel(base, style, c.tunnel, { x: p.door.x, z: p.up ? p.door.z + 1 : zSpine + half + 1 }, { x: p.door.x, z: p.up ? zSpine - half - 1 : p.door.z - 1 }, p.half, 0, inner);
  // Open the insides: tunnels, then the doorways in the room walls and in the main tunnel's walls.
  const open = (x1, z1, x2, z2, g) => opened(base, style, x1, z1, x2, z2, g);
  for (const t of inner) open(t.x1, t.z1, t.x2, t.z2, 0);
  for (const p of placed) { // doorway: as wide as the tunnel where the room allows it, 3 high at most
    open(p.door.x - p.half, p.door.z, p.door.x + p.half, p.door.z, p.door.g);
    for (let x = p.door.x - p.half; x <= p.door.x + p.half; x++) for (const y of [FL + 1, FL + 2]) base.reserve(x, y, p.door.z);
  }
  entrance(base, style, c, spine, zSpine, half);
  // The air above the roofs belongs to the base too: roofs must be safe to stand on. Underground
  // there is rock on top.
  if (c.site !== "underground") airOver(base);
  for (let y = FL + 1; y <= FL + 2; y++) for (let x = spine.x1; x <= spine.x2; x++) base.reserve(x, y, zSpine);
  light(base, style, c, reg); base.way = wayOf(c); base.label = "Base"; base.doors = placed.map(p => ({ x: p.door.x, y: FL + 1, z: p.door.z }));
  for (const i of base.cells.keys()) if (base.cells[i] > 1 && !base.group[i]) base.group[i] = 0;
  return base;
}
const withDoor = bp => bp;
const areaOf = (r, kind) => ({ name: r.label, notes: r.notes, kind, box: { x1: 0, y1: 0, z1: 0, x2: r.sx - 1, y2: r.sy - 1, z2: r.sz - 1 }, ...(r.chests ? { chests: r.chests } : {}), ...spots(r, p => ({ ...p })) });
function opened(bp, style, x1, z1, x2, z2, g, dy = 0) {
  for (let x = x1; x <= x2; x++) for (let z = z1; z <= z2; z++) {
    const set = (y, n, props) => { const i = bp.at(x, y + dy, z); bp.cells[i] = bp.code(n, props); bp.group[i] = g; };
    style.blocks ? set(FL, style.slab, { type: "bottom" }) : set(FL, style.wall); for (let y = FL + 1; y <= (style.low ? FL + 2 : FL + 3); y++) set(y, "air");
  }
}
function airOver(bp) {
  for (let y = bp.sy - 1; y > 0; y--) for (let z = 0; z < bp.sz; z++) for (let x = 0; x < bp.sx; x++)
    if (bp.isAny(x, y, z) && !bp.isAny(x, y - 1, z) && !bp.isAir(x, y - 1, z)) { bp.cells[bp.at(x, y, z)] = 1; bp.group[bp.at(x, y, z)] = bp.group[bp.at(x, y - 1, z)]; }
}
const wayOf = c => ({ blocks: c.proof !== "light", light: c.proof !== "blocks", minLight: c.minLight });
// ---- A base on several floors (floors.js says what goes where).
function stacked(c, reg) {
  const { PITCH, HALF, WALL } = floors, style = styleOf(c, reg);
  const made = c.rooms.map(r => { const R = ROOMS[r.type]; return { type: r.type, bp: R.make(style, r.options), far: R.apart || 0 }; });
  const found = floors.arrange(made, c);
  if (!found.places) throw bad(`${made[found.fail]?.bp.label || "The base"}: no place left for it within ${c.chunks} chunk${c.chunks === 1 ? "" : "s"} of the storage room on ${c.floors} floor${c.floors === 1 ? "" : "s"}. Allow more chunks or floors, split it into smaller rooms, or take a room off the list`);
  const at = found.places, low = Math.min(...at.map(p => p.f)); for (const p of at) { p.b = p.boxes.map(b => ({ ...b, y1: b.y1 - low * PITCH, y2: b.y2 - low * PITCH })); p.f -= low; p.y -= low * PITCH; }
  const n = Math.max(...at.map(p => p.f)) + 1, doors = at.map(p => ({ f: p.f, up: p.up, x: p.door }));
  const reach = Array.from({ length: n }, (_, f) => { const l = doors.filter(d => d.f === f).map(d => d.x); return l.length ? [Math.min(...l) - HALF - 2, Math.max(...l) + HALF + 2] : [Infinity, -Infinity]; });
  const steps = floors.stairs(doors, n, { from: Math.min(...reach.map(r => r[0])), to: Math.max(...reach.map(r => r[1])) });
  for (const s of steps) { const [a, b] = floors.span(s); for (const f of [s.f, s.f + 1]) reach[f] = [Math.min(reach[f][0], a), Math.max(reach[f][1], b)]; }
  // The way in: on the floor where the villagers go, as they are brought by hand. On the ground it's the lowest one.
  const live = at.find(p => made[p.i].type === "breeder") || at.find(p => floors.VILLAGERS.test(made[p.i].type)), way = c.site === "ground" || !live ? 0 : live.f; if (reach[way][0] > reach[way][1]) reach[way] = [0, 4];
  if (c.entrance !== "closed") reach[way][0] -= 1;   // room for the button beside the door
  const minX = Math.min(...reach.map(r => r[0] - 1), ...at.map(p => p.x)) - (c.entrance === "iron_door" ? 1 : 0), maxX = Math.max(...reach.map(r => r[1] + 1), ...at.map(p => p.x2)), minZ = Math.min(-WALL, ...at.map(p => p.z)), maxZ = Math.max(WALL, ...at.map(p => p.z2));
  const base = new Blueprint(maxX - minX + 1, 1 + Math.max((n - 1) * PITCH + FL + 4, ...at.map(p => p.y + made[p.i].bp.sy)), maxZ - minZ + 1), Z = -minZ; base.group = new Uint8Array(base.cells.length); base.groups = [{ name: "Tunnels and stairs" }];
  // From the lowest floor up. What is roof of one room and floor of another belongs to the lower one, which would stay open without it.
  for (const p of [...at].sort((a, b) => a.y - b.y || a.i - b.i)) {
    const m = made[p.i], room = p.up ? m.bp.rotated(2) : m.bp, g = p.i + 1, had = base.group.slice(), was = base.cells.slice();
    room.areas = []; room.into(base, p.x - minX, p.y, p.z + Z, { group: g }); for (let i = 0; i < was.length; i++) if (was[i] && base.group[i] === g) base.group[i] = had[i];
    p.room = room;
  }
  at.forEach((p, i) => { const { room } = p, a = areaOf(room, made[i].type), t = new Blueprint(1, 1, 1); t.areas = [a]; t.into(base, p.x - minX, p.y, p.z + Z); base.groups.push({ name: room.label, notes: room.notes, type: made[i].type, floor: p.f }); });
  const extra = []; at.forEach((p, i) => { if (made[i].bp.rest) extra.push([splitOff(base, made[i].bp, p, { x: p.x - minX, y: p.y, z: p.z + Z }, made[i].type, p.f), i]); });
  // Tunnels from the top down, so that the edge of a floor is a whole block under the walls and not the slab of the roof below.
  const inner = [];
  for (let f = n - 1; f >= 0; f--) { const dy = f * PITCH; if (reach[f][0] <= reach[f][1]) tunnel(base, style, c.tunnel, { x: reach[f][0] - minX, z: Z }, { x: reach[f][1] - minX, z: Z }, HALF, 0, inner, dy);
    for (const p of at) if (p.f === f && p.far) tunnel(base, style, c.tunnel, { x: p.door - minX, z: Z + (p.up ? p.z2 + 1 : WALL) }, { x: p.door - minX, z: Z + (p.up ? -WALL : p.z - 1) }, 0, 0, inner, dy); }
  for (const t of inner) opened(base, style, t.x1, t.z1, t.x2, t.z2, 0, t.dy);
  base.doors = at.map(p => {
    const x = p.door - minX, z = Z + (p.up ? p.z2 : p.z), h = p.far ? 0 : HALF, y = p.y + FL;
    opened(base, style, x - h, z, x + h, z, p.i + 1, p.y); for (let a = x - h; a <= x + h; a++) for (const b of [y + 1, y + 2]) base.reserve(a, b, z);
    return { x, y: y + 1, z };
  });
  for (const [, i] of extra) base.doors.push({ ...base.doors[i] });   // one for every area
  // Stairs: the first step lies in the floor, the third just under the next one.
  const step = [`${c.wall}_stairs`, `${c.wall.replace(/s$/, "")}_stairs`, `${c.wall.replace(/_planks$|_block$/, "")}_stairs`].find(q => reg.blocksByName[q]) || "cobblestone_stairs";
  for (const s of steps) for (let k = 0; k < 3; k++) {
    const x = s.x + k * s.dir - minX, z = Z + s.z, y = s.f * PITCH + FL, set = (h, name, props) => { base.set(x, h, z, name, props); base.group[base.at(x, h, z)] = 0; };
    for (let h = y; h < y + k; h++) set(h, style.wall); set(y + k, step, { facing: s.dir > 0 ? "east" : "west", half: "bottom", shape: "straight" });
    for (let h = y + k + 1; h <= y + PITCH + 2; h++) { set(h, "air"); base.reserve(x, h, z); }
  }
  for (let f = 0; f < n; f++) for (let x = reach[f][0]; x <= reach[f][1]; x++) for (const y of [1, 2]) base.reserve(x - minX, f * PITCH + FL + y, Z);
  entrance(base, style, c, { x1: reach[way][0] - minX, x2: reach[way][1] - minX }, Z, HALF, way * PITCH);
  // Roofs with the sky over them are part of the base. What lies hidden between two floors isn't: it is all slabs and nothing gets there.
  if (c.site !== "underground") for (let z = 0; z < base.sz; z++) for (let x = 0; x < base.sx; x++) for (let y = base.sy - 2; y >= 0; y--) if (!base.isAny(x, y, z)) { if (!base.isAir(x, y, z)) { const i = base.at(x, y + 1, z); if (!base.cells[i]) { base.cells[i] = 1; base.group[i] = base.group[base.at(x, y, z)]; } } break; }
  // The rooms above stand on the storage room: nothing whole over its chests. Lights come after that and mustn't undo it.
  lids.free(base, facts(reg), { wall: style.wall, slab: style.slab, put: (x, y, z, n, p) => { base.cells[base.at(x, y, z)] = base.code(n, p); } });
  light(base, style, c, reg); base.way = wayOf(c); base.label = "Base";
  const k = made.findIndex(m => m.type === "storage"), hub = at[k] || { door: 0, f: 0, up: false, z: 0, z2: 0 };
  // The middle of the storage room, or the free spot next to it: a bot has to be able to stand there.
  const free = ([x, z]) => [1, 2].every(y => base.isAir(x, hub.y + FL + y, z)), mx = Math.round(hub.cx) - minX, mz = Math.round(hub.cz) + Z;
  base.middle = null; if (k >= 0) for (let d = 0; d < 12 && !base.middle; d++) for (const [x, z] of [[mx, mz], [mx - d, mz], [mx + d, mz], [mx, mz + d], [mx, mz - d]]) if (free([x, z]) && !base.middle) base.middle = { x, y: hub.y + FL + 1, z };
  // What addRoom needs to go on from here, in the solver's own coordinates. ox, oz: from those to the plan's.
  base.floors = n; base.frame = { ox: -minX, oz: Z, reach, way, steps, rooms: at.map(({ f, up, far, x, z, y, door, cx, cz, x2, z2, boxes, spots, i }) => ({ type: made[i].type, f, up, far, x, z, y, door, cx, cz, x2, z2, boxes, spots })) };
  return base;
}

// The part of a big room that can wait (bp.rest: its chests from there on) becomes a room of its own on the list.
function splitOff(base, bp, p, o, type, f) {
  const g = base.groups.length, box = { x1: Infinity, y1: Infinity, z1: Infinity, x2: -Infinity, y2: -Infinity, z2: -Infinity }; let first = null;
  for (let y = FL + 1; y < bp.top; y++) for (let z = bp.rest.z; z < bp.sz - 1; z++) for (let x = 1; x < bp.sx - 1; x++) {
    if (!/chest$|barrel$|_slab$/.test(bp.get(x, y, z)?.name)) continue; const [a, b] = p.up ? [bp.sx - 1 - x, bp.sz - 1 - z] : [x, z], X = o.x + a, Y = o.y + y, W = o.z + b;
    base.group[base.at(X, Y, W)] = g; first ||= { x: X, y: Y, z: W, role: "storage" };
    box.x1 = Math.min(box.x1, X); box.x2 = Math.max(box.x2, X); box.y1 = Math.min(box.y1, Y); box.y2 = Math.max(box.y2, Y); box.z1 = Math.min(box.z1, W); box.z2 = Math.max(box.z2, W);
  }
  base.groups.push({ name: bp.rest.name, type, floor: f }); base.areas.push({ name: bp.rest.name, notes: [], kind: type, box, chests: [first] }); return g;
}
// Another room for a base on several floors: it goes where it is best now, on the floors there are. The tunnel gets
// longer where it has to, and nothing that stands moves.
function addStacked(bp, room, c, R, reg, turn) {
  const { PITCH, HALF, WALL } = floors, old = bp.rotated(4 - turn), F = old.frame, style = styleOf(c, reg), options = c.rooms[0].options; if (old.groups.length > 250) throw bad("This base has as many rooms as one can have");
  const made = { type: room.type, bp: R.make(style, options), far: R.apart || 0 }, crosses = (s, p) => (s.f === p.f || s.f + 1 === p.f) && s.z === (p.up ? -1 : 1) && p.door + HALF >= floors.span(s)[0] && p.door - HALF <= floors.span(s)[1];
  const found = floors.arrange([made], { floors: old.floors, chunks: c.chunks, villagers: c.villagers, grow: c.grow, site: c.site }, { fixed: F.rooms, taken: F.rooms.flatMap(r => r.boxes), spots: F.rooms.flatMap(r => r.spots), only: p => !F.steps.some(s => crosses(s, p)) && !(p.f === F.way && p.door - HALF < F.reach[F.way][0] + 1) });
  if (!found.places) throw bad(`${R.label}: no place left for it within ${c.chunks} chunk${c.chunks === 1 ? "" : "s"} of the storage room. Allow more chunks`);
  const p = found.places[0], was = F.reach[p.f], reach = [Math.min(was[0], p.door - HALF - 2), Math.max(was[1], p.door + HALF + 2)], r = p.up ? made.bp.rotated(2) : made.bp, g = old.groups.length, dy = p.y;
  const dx = Math.max(0, -(p.x + F.ox), -(reach[0] - 1 + F.ox)), dz = Math.max(0, -(p.z + F.oz)), ox = F.ox + dx, Z = F.oz + dz;
  const out = new Blueprint(Math.max(old.sx + dx, p.x2 + ox + 1, reach[1] + 2 + ox), Math.max(old.sy, dy + r.sy + 1), Math.max(old.sz + dz, p.z2 + Z + 1)), mine = Array.from(old.group);
  out.group = new Uint8Array(out.cells.length); out.groups = [...old.groups, { name: r.label, notes: r.notes, type: room.type, floor: p.f }]; old.into(out, dx, 0, dz);
  for (let i = 0; i < old.cells.length; i++) if (old.cells[i]) { const q = old.xyz(i); out.group[out.at(q.x + dx, q.y, q.z + dz)] = mine[i]; }
  // What the bots put there themselves and have to take out again.
  const open = (x, y, z, n, props) => { const i = out.at(x, y, z), w = out.palette[out.cells[i]], k = out.code(n, props); if (out.cells[i] === k) return; if (w && w.name !== "air") out.openings.push([x, y, z]); out.cells[i] = k; };
  const floor = style.blocks ? [style.slab, { type: "bottom" }] : [style.wall], tall = style.low ? FL + 2 : FL + 3, door = p.door + ox, wall = Z + (p.up ? -WALL : WALL), half = p.far ? 0 : HALF, inner = [];
  // The new parts by themselves.
  const fresh = new Blueprint(out.sx, out.sy, out.sz); fresh.group = new Uint8Array(fresh.cells.length); fresh.groups = out.groups; r.areas = [areaOf(r, room.type)];
  r.into(fresh, p.x + ox, dy, p.z + Z, { group: g }); if (made.bp.rest) splitOff(fresh, made.bp, p, { x: p.x + ox, y: dy, z: p.z + Z }, room.type, p.f);
  if (p.far) tunnel(fresh, style, c.tunnel, { x: door, z: p.up ? p.z2 + Z + 1 : wall }, { x: door, z: p.up ? wall : p.z + Z - 1 }, 0, 0, inner, dy);
  const longer = [[was[0] - 1, reach[0], -1], [was[1] + 1, reach[1], 1]].filter(([a, b, d]) => (b - a) * d >= 0); for (const [a, b] of longer) tunnel(fresh, style, c.tunnel, { x: a + ox, z: Z }, { x: b + ox, z: Z }, HALF, 0, inner, dy);
  for (const t of inner) opened(fresh, style, t.x1, t.z1, t.x2, t.z2, 0, t.dy); const dzr = Z + (p.up ? p.z2 : p.z); opened(fresh, style, door - half, dzr, door + half, dzr, g, dy);
  if (c.site !== "underground") airOver(fresh);
  // Into the plan. Air over a roof with nothing on top gives way, air inside doesn't. The floor of the new room replaces the roof under it; everything else that stands stays.
  const top = new Int16Array(out.sx * out.sz).fill(-1); for (let z = 0; z < out.sz; z++) for (let x = 0; x < out.sx; x++) for (let y = out.sy - 1; y >= 0; y--) if (!out.isAny(x, y, z)) { if (out.isAir(x, y, z)) top[z * out.sx + x] = y; break; }
  // Above the roofs only lights stood, and slabs: those give way too.
  const outside = ({ x, y, z }) => !F.rooms.some(q => q.boxes.some(b => x >= b.x1 + ox && x <= b.x2 + ox && z >= b.z1 + Z && z <= b.z2 + Z && y >= b.y1 && y <= b.y2)) && !(Math.abs(z - Z) <= WALL && F.reach.some((q, f) => x >= q[0] - 1 + ox && x <= q[1] + 1 + ox && y >= f * PITCH && y <= f * PITCH + tall + 1));
  for (let i = 0; i < fresh.cells.length; i++) {
    if (!fresh.cells[i]) continue; const q = fresh.xyz(i), w = fresh.palette[fresh.cells[i]], had = out.cells[i], roofAir = had === 1 && top[q.z * out.sx + q.x] === q.y;
    if (!had || roofAir) { out.cells[i] = out.code(w.name, w.props); out.group[i] = fresh.group[i]; } else if (had > 1 && fresh.group[i] >= g && (q.y <= dy + FL && w.name !== "air" || outside(q))) open(q.x, q.y, q.z, w.name, w.props);
  }
  // The old end of the tunnel and the wall in front of the new room are opened, and what hung on them goes.
  const through = [...longer.map(([a, , d]) => ({ x1: a + ox, x2: a + ox, z1: Z - HALF, z2: Z + HALF, hung: [a + ox - d, 0, d > 0 ? "west" : "east"] })), { x1: door - half, x2: door + half, z1: wall, z2: wall, hung: [0, p.up ? 1 : -1, p.up ? "south" : "north"] }];
  for (const t of through) for (let x = t.x1; x <= t.x2; x++) for (let z = t.z1; z <= t.z2; z++) {
    open(x, dy + FL, z, ...floor); for (let y = dy + FL + 1; y <= dy + tall; y++) { open(x, y, z, "air"); const [a, b] = t.x1 === t.x2 && t.z1 !== t.z2 ? [t.hung[0], z] : [x, z + t.hung[1]], h = out.get(a, y, b); if (/wall_torch$|_button$/.test(h?.name) && h.props.facing === t.hung[2]) open(a, y, b, "air"); }
  }
  for (const i of fresh.reserved) out.reserved.add(i); for (const [i, v] of fresh.bright) out.bright.set(i, v); for (const [i, v] of fresh.late) out.late.set(i, v); for (const [i, l] of fresh.after) out.after.set(i, [...l]); out.carts.push(...fresh.carts); out.sealed.push(...fresh.sealed); out.areas.push(...fresh.areas);
  const moved = q => ({ ...q, x: q.x + dx, z: q.z + dz }), spot = { x: door, y: dy + FL + 1, z: dzr }; out.entrance = moved(old.entrance); out.middle = old.middle && moved(old.middle); out.floors = old.floors; out.doors = [...old.doors.map(moved), ...fresh.areas.map(() => ({ ...spot }))];
  out.frame = { ox, oz: Z, way: F.way, steps: F.steps, reach: F.reach.map((q, f) => f === p.f ? reach : q), rooms: [...F.rooms, { type: room.type, f: p.f, up: p.up, far: p.far, x: p.x, z: p.z, y: p.y, door: p.door, cx: p.cx, cz: p.cz, x2: p.x2, z2: p.z2, boxes: p.boxes, spots: p.spots }] };
  for (let x = door - half; x <= door + half; x++) for (let z = Math.min(wall, dzr); z <= Math.max(wall, dzr); z++) for (const y of [1, 2]) out.reserve(x, dy + FL + y, z); for (const [a, b] of longer) for (let x = Math.min(a, b) - 1; x <= Math.max(a, b) + 1; x++) for (const y of [1, 2]) out.reserve(x + ox, dy + FL + y, Z);
  // A saved plan doesn't say what has to stay free: no light on the stairs.
  for (const q of F.steps) for (let k = -1; k < 4; k++) for (let y = q.f * PITCH + FL + 1; y <= q.f * PITCH + FL + PITCH + 2; y++) out.reserve(q.x + k * q.dir + ox, y, Z + q.z);
  // Only the new parts get lights and slabs, as in addRoom.
  const dark = [...out.dark, ...fresh.dark]; out.dark = [...dark, ...F.rooms.flatMap(q => q.boxes.map(b => ({ x1: b.x1 + ox, x2: b.x2 + ox, z1: b.z1 + Z, z2: b.z2 + Z, y1: q.y + FL, y2: b.y2 }))), ...F.reach.map((q, f) => ({ x1: q[0] - 1 + ox + (f === p.f && reach[0] < q[0] ? 6 : 0), x2: q[1] + 1 + ox - (f === p.f && reach[1] > q[1] ? 6 : 0), z1: Z - WALL, z2: Z + WALL, y1: f * PITCH + FL, y2: f * PITCH + FL + 3 }))];
  lids.free(out, facts(reg), { wall: style.wall, slab: style.slab, put: open });
  const before = out.cells.slice(); light(out, style, c, reg); out.dark = dark; for (let i = 0; i < before.length; i++) if (before[i] > 1 && out.cells[i] !== before[i]) { const q = out.xyz(i); out.openings.push([q.x, q.y, q.z]); }   // a lamp in what is roof and floor
  return finishAdded(out, old, c, turn, room, options);
}
function finishAdded(out, old, c, turn, room, options) {
  out.label = "Base"; out.way = wayOf(c);
  const o = old.report || {}, n = out.report, both = k => [...(o[k] || []), ...(n[k] || [])], count = v => Array.isArray(v) ? v.length : v || 0; out.report = { ...n, lights: count(o.lights) + n.lights, capped: count(o.capped) + n.capped, unsafe: both("unsafe"), thirsty: both("thirsty"), dim: both("dim"), ...(n.landings ? { landings: both("landings") } : {}) };
  return { bp: out.rotated(turn), room: { type: room.type, options } };
}

// Lights and slabs where they are still needed, then the check.
function light(bp, style, c, reg) {
  const f = facts(reg); if (c.site === "end") spawn.lower(bp, f, style.glass);
  const ceiling = LAMPS.indexOf(c.lamp) > 2 ? c.lamp : c.site === "end" ? null : "glowstone";   // no Nether trip for a base in the End
  bp.report = spawn.proof(bp, f, { ...wayOf(c), lamp: c.lamp, ceiling, slab: style.slab });
  if (c.site === "end") bp.report.landings = spawn.landings(bp, f);
}

// Another room for a base that stands already, or is being built: at the far end of the main tunnel, which gets
// longer. Nothing the plan had before moves or changes, whichever version of the plugin drew it; only the wall
// that ended the tunnel is opened (bp.openings: the bots put that wall there themselves, so they may take it out).
// bp: the finished plan, turned the way it is built. room: { type, options }. -> the longer plan, turned the same way
const LIVES = /^(trading|librarians|breeder)$/;   // villagers: how many a chunk may hold was counted for the whole base
function addRoom(bp, room, conf, reg, turn = 0) {
  const R = Object.hasOwn(ROOMS, room?.type) && ROOMS[room.type]; if (!R) throw bad(`Unknown room "${room?.type}"`);
  if (LIVES.test(room.type) && !bp.frame) throw bad(`${R.label}: how many villagers a chunk may hold is counted for the whole base, so this one can't be added later`);
  const c = validate({ rooms: [{ type: room.type, options: room.options || {} }] }, { ...DEFAULTS, ...conf, floors: bp.floors || 0, rooms: [] }, reg), style = styleOf(c, reg), half = (c.tunnelWidth - 1) / 2, options = c.rooms[0].options;
  if (bp.frame) return addStacked(bp, room, { ...c, floors: bp.floors, chunks: conf?.chunks ?? c.chunks }, R, reg, turn);
  const old = bp.rotated(4 - turn); if (!old.entrance || !old.group || !old.groups || old.groups.length > 250) throw bad("A room can only be added to a base made of rooms");
  // The end of the main tunnel: the first cell in line with the way in that isn't open.
  const { x: ex, z: zs } = old.entrance; let end = ex + 1; while (old.inside(end, FL + 1, zs) && old.isAir(end, FL + 1, zs)) end++;
  if (end < ex + 3 || !old.inside(end, FL + 1, zs)) throw bad("The end of the main tunnel isn't where it should be, so no room can be added");
  const made = R.make(style, options), far = Math.max(c.gap, R.apart || 0), near = far > c.gap ? 0 : half, over = far > c.gap ? 32 : c.gap;
  const sideOf = up => {   // the first place along the tunnel where it keeps its distance from every other room
    const r = up ? made.rotated(2) : made, z1 = up ? zs - half - 1 - far - r.sz : zs + half + 1 + far + 1, z2 = z1 + r.sz - 1; let x = end + 2;
    for (const a of old.areas) { const m = a.kind === "endgrinder" ? Math.max(over, 32) : over; if (a.box.z1 <= z2 + m && a.box.z2 >= z1 - m && (up ? a.box.z1 < zs : a.box.z1 > zs)) x = Math.max(x, a.box.x2 + m + 1); }
    return { up, r, x: Math.max(x, end + 2 + half - r.door.x), z: z1 };
  };
  const a = sideOf(true), b = sideOf(false), side = b.x + b.r.door.x < a.x + a.r.door.x ? b : a, { r, up } = side, door = { x: side.x + r.door.x, z: side.z + r.door.z }, stop = door.x + half + 2;
  const dz = Math.max(0, -side.z), out = new Blueprint(Math.max(old.sx, side.x + r.sx, stop + 2), Math.max(old.sy, r.sy + 1), Math.max(old.sz, side.z + r.sz) + dz), g = old.groups.length;
  out.group = new Uint8Array(out.cells.length); out.groups = [...old.groups, { name: r.label, notes: r.notes, type: room.type }];
  old.into(out, 0, 0, dz); for (let i = 0; i < old.cells.length; i++) if (old.cells[i]) { const p = old.xyz(i); out.group[out.at(p.x, p.y, p.z + dz)] = old.group[i]; }
  const z0 = zs + dz, dx = door.x, dzr = door.z + dz, inner = [];
  // The old end wall goes, and what hung on it.
  const was = (x, y, z) => out.get(x, y, z), clear = (x, y, z, n, p) => { const w = was(x, y, z); if (w && w.name !== "air") out.openings.push([x, y, z]); out.cells[out.at(x, y, z)] = out.code(n, p); };
  const high = style.low ? FL + 2 : FL + 3;
  for (let z = z0 - half; z <= z0 + half; z++) for (let y = FL + 1; y <= high; y++) { if (/_torch$|_button$/.test(was(end - 1, y, z)?.name)) clear(end - 1, y, z, "air"); clear(end, y, z, "air"); }
  for (let z = z0 - half; z <= z0 + half; z++) clear(end, FL, z, ...(style.blocks ? [style.slab, { type: "bottom" }] : [style.wall]));
  r.areas = [areaOf(r, room.type)];
  // Air the old plan keeps over its roofs doesn't count where the new parts go.
  const fresh = new Blueprint(out.sx, out.sy, out.sz); fresh.group = new Uint8Array(fresh.cells.length); fresh.groups = out.groups;
  r.into(fresh, side.x, 0, side.z + dz, { group: g });
  tunnel(fresh, style, c.tunnel, { x: end + 1, z: z0 }, { x: stop, z: z0 }, half, 0, inner);
  tunnel(fresh, style, c.tunnel, { x: dx, z: up ? dzr + 1 : z0 + half + 1 }, { x: dx, z: up ? z0 - half - 1 : dzr - 1 }, near, 0, inner);
  for (const t of inner) opened(fresh, style, t.x1, t.z1, t.x2, t.z2, 0); opened(fresh, style, dx - near, dzr, dx + near, dzr, g);
  for (let x = dx - near; x <= dx + near; x++) for (const y of [FL + 1, FL + 2]) fresh.reserve(x, y, dzr);
  if (c.site !== "underground") airOver(fresh);
  for (let i = 0; i < fresh.cells.length; i++) if (fresh.cells[i] && out.cells[i] <= 1 && !(out.cells[i] === 1 && fresh.xyz(i).x <= end && fresh.xyz(i).y <= high)) { const w = fresh.palette[fresh.cells[i]]; if (out.cells[i] === 1 && w.name === "air") continue; out.cells[i] = out.code(w.name, w.props); out.group[i] = fresh.group[i]; }
  for (const i of fresh.reserved) out.reserved.add(i); for (const [i, v] of fresh.bright) out.bright.set(i, v); for (const [i, v] of fresh.late) out.late.set(i, v); for (const [i, l] of fresh.after) out.after.set(i, [...l]); out.carts.push(...fresh.carts); out.dark.push(...fresh.dark); out.sealed.push(...fresh.sealed); out.areas.push(...fresh.areas);
  out.entrance = { x: ex, y: old.entrance.y, z: z0 }; out.doors = [...(old.doors || []).map(d => ({ ...d, z: d.z + dz })), { x: dx, y: FL + 1, z: dzr }];
  for (let x = end - 1; x <= stop; x++) for (let y = FL + 1; y <= FL + 2; y++) out.reserve(x, y, z0);
  // Only the new parts, and the last few steps of the old tunnel, get lights and slabs: what is dark or open on purpose in the old rooms isn't in a saved plan.
  const dark = out.dark, all = { y1: 0, y2: out.sy - 1 }, sz = out.sz - 1; out.dark = [...dark, { ...all, x1: 0, x2: Math.max(ex, end - 6), z1: 0, z2: sz }, { ...all, x1: 0, x2: end, z1: 0, z2: z0 - half - 2 }, { ...all, x1: 0, x2: end, z1: z0 + half + 2, z2: sz }, ...old.areas.map(({ box: b }) => ({ ...all, x1: b.x1, x2: b.x2, z1: b.z1 + dz, z2: b.z2 + dz }))];
  light(out, style, c, reg); out.dark = dark; return finishAdded(out, old, c, turn, room, options);
}
function entrance(bp, style, c, spine, z, half, dy = 0) {
  const FL = 1 + dy;   // the floor it is on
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
function everything(site, without = [], stories = 0) {
  if (stories) return small(site);   // without: farms nobody has a use for (wants.js)
  const own = { crops: { crops: ["wheat"] }, trading: null, breeder: { beds: 20, crop: "none" } }, list = ["storage", "librarians", "librarians", "librarians", "breeder", ...Object.keys(ROOMS).filter(t => !["storage", "librarians", "breeder", "trading"].includes(t))];
  return list.filter(t => !without.includes(t) && ROOMS[t].not !== site && (!ROOMS[t].only || ROOMS[t].only === site)).map(type => ({ type, options: own[type] || {} }));
}
// What a base on several floors starts with: all it takes from an empty bag to a full diamond kit with every book
// librarians sell, and nothing else. Every other room can be added.
function small(site) {
  const farmers = 50, books = 42;   // librarians sell 40 different vanilla books; two spare
  return [["storage", { length: 23, aisles: 6 }], ["furnace"], ["workshop"], ["librarians", { villagers: books / 2 }], ["librarians", { villagers: books / 2 }], ["breeder", { beds: 20, crop: "none" }], ["trading", { villagers: farmers / 2, perChunk: 12, jobs: ["farmer"], stations: false }], ["trading", { villagers: farmers / 2, perChunk: 12, jobs: ["farmer"], stations: false }], ...Array(3).fill(["crops", { strips: 3, plots: 3, crops: ["potatoes", "carrots"] }]), ["sugarcane"], ["anvil"], ["enchanting"], [site === "end" ? "endgrinder" : "mobtower"]].map(([type, options = {}]) => ({ type, options }));
}
// Two plans the same? What a plan from an older version doesn't say is read the way it was planned then.
const known = (p, reg) => p && validate(p, { ...DEFAULTS, ...(p.rooms?.length ? { ...(p.floors === undefined ? { floors: 0 } : {}), ...(p.compact === undefined ? { compact: false } : {}) } : {}) }, reg);
module.exports = { known, everything, build, addRoom, validate, DEFAULTS, LAMPS, wallOk, slabOf, styleOf };
