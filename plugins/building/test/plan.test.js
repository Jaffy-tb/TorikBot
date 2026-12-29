// The plans: every room and every way of spawnproofing is checked block by block with the game's
// own spawning rules, and schematics are read back exactly.
const test = require("node:test"), assert = require("node:assert"), zlib = require("node:zlib");
const nbt = require("prismarine-nbt"), registry = require("prismarine-registry")("26.1");
const { ROOMS } = require("../src/rooms"), planner = require("../src/planner"), files = require("../src/files"), spawn = require("../src/spawn"), store = require("../src/store"), world = require("../src/world");
const { facts } = require("../src/blocks"), { Blueprint, matches } = require("../src/blueprint"), { createProject, PHASE } = require("../src/project"), place = require("../src/place");
const f = facts(registry), everything = Object.keys(ROOMS), fits = site => everything.filter(t => ROOMS[t].not !== site && (!ROOMS[t].only || ROOMS[t].only === site)), all = fits("sky");

for (const proof of ["both", "blocks", "light"]) test(`no normal mob can spawn in any room (${proof})`, () => {
  for (const site of ["sky", "underground", "end"]) for (const type of fits(site)) {
    const bp = planner.build({ rooms: [{ type }], site, proof }, registry), c = spawn.check(bp, f, bp.way);
    assert.equal(c.unsafe.length, 0, `${type} ${site}: ${c.unsafe.slice(0, 3)}`); assert.equal(bp.report.thirsty.length, 0, `${type}: crops need light`);
  }
});
test("a base with every room, turned every way, stays safe and complete", () => {
  const bp = planner.build({ rooms: all.map(type => ({ type })), site: "sky" }, registry), count = bp.count();
  for (let t = 0; t < 4; t++) { const r = bp.rotated(t); assert.equal(r.count(), count); assert.equal(spawn.check(r, f, bp.way).unsafe.length, 0); assert.deepEqual(r.materials(registry), bp.materials(registry)); }
});
test("the checker does find dark and open places", () => {
  const bp = new Blueprint(5, 5, 5); bp.fill(0, 0, 0, 4, 4, 4, "stone"); bp.fill(1, 1, 1, 3, 3, 3, "air");
  assert.equal(spawn.check(bp, f, { blocks: false, light: true, minLight: 1 }).unsafe.length, 9);
  bp.set(2, 1, 2, "torch"); assert.equal(spawn.check(bp, f, { blocks: false, light: true, minLight: 1 }).unsafe.length, 0); assert.equal(spawn.check(bp, f, { blocks: true }).unsafe.length > 0, true);
});
test("lighting an existing place adds torches only", () => {
  const bp = new Blueprint(9, 5, 9); bp.fill(0, 0, 0, 8, 4, 8, "stone"); bp.fill(1, 1, 1, 7, 3, 7, "air");
  const { plan, report } = world.lights(bp, f, {}); assert.equal(report.unsafe.length, 0); assert.ok(plan.count() > 0); for (const [, w] of plan.blocks()) assert.match(w.name, /torch$/);
});
test("plans are stored and read back the same", () => {
  const bp = planner.build({ rooms: [{ type: "pumpkin" }, { type: "mobtower" }] }, registry).rotated(1), b = store.unpack(store.pack(bp));
  assert.deepEqual([...b.cells], [...bp.cells]); assert.deepEqual(b.palette, bp.palette); assert.deepEqual([...b.late], [...bp.late]); assert.deepEqual(b.sealed, bp.sealed); assert.deepEqual(b.entrance, bp.entrance);
});

const s = (type, value) => ({ type, value }), xyz = (x, y, z) => s("compound", { x: s("int", x), y: s("int", y), z: s("int", z) }), gz = v => zlib.gzipSync(nbt.writeUncompressed({ type: "compound", name: "", value: v }, "big"));
function litematic(names, size, cells, pos = [0, 0, 0]) {
  const bits = Math.max(2, 32 - Math.clz32(names.length - 1)), longs = Array(Math.ceil(cells.length * bits / 64)).fill(0n);
  cells.forEach((c, i) => { const b = i * bits, w = Math.floor(b / 64), o = BigInt(b % 64); longs[w] |= BigInt.asUintN(64, BigInt(c) << o); if (o + BigInt(bits) > 64n) longs[w + 1] |= BigInt(c) >> (64n - o); });
  return gz({ Metadata: s("compound", { Name: s("string", "Hut") }), Regions: s("compound", { a: s("compound", { Position: xyz(...pos), Size: xyz(...size),
    BlockStatePalette: s("list", s("compound", names.map(([n, p]) => ({ Name: s("string", `minecraft:${n}`), ...(p ? { Properties: s("compound", Object.fromEntries(Object.entries(p).map(([k, v]) => [k, s("string", v)]))) } : {}) })))),
    BlockStates: s("longArray", longs.map(l => [Number(BigInt.asIntN(32, l >> 32n)), Number(BigInt.asIntN(32, l))])) }) }) });
}
test("a .litematic is read block by block, also where a number crosses two longs", () => {
  const names = [["air"], ["stone"], ["oak_stairs", { facing: "east", half: "top" }], ["glass"], ["dirt"], ["oak_planks"], ["bricks"], ["cobblestone"], ["sand"]], cells = Array.from({ length: 210 }, (_, i) => (i * 7 + 3) % 9);
  for (const size of [[7, 5, 6], [-7, 5, -6]]) { const bp = files.read(litematic(names, size, cells), "a.litematic"); assert.deepEqual([bp.sx, bp.sy, bp.sz], [7, 5, 6]); cells.forEach((c, i) => { assert.equal(bp.palette[bp.cells[i]].name, names[c][0]); if (c === 2) assert.equal(bp.palette[bp.cells[i]].props.half, "top"); }); }
});
test("damaged and foreign files are refused with a reason", () => {
  assert.throws(() => files.read(Buffer.from("nope"), "x"), /schematic/); assert.throws(() => files.read(gz({ a: s("int", 1) }), "x"), /no blocks/); assert.throws(() => files.read(litematic([["air"]], [2, 2, 2], Array(8).fill(0)), "x"), /empty/);
});
test("half built chests, stairs and slabs are told apart from finished ones", () => {
  const d = (n, p) => f.of(n, p); assert.ok(!matches(d("oak_stairs", { facing: "east" }), { name: "oak_stairs", props: { facing: "west", half: "bottom" } })); assert.ok(matches(d("wall_torch", { facing: "east" }), { name: "wall_torch", props: { facing: "east" } })); assert.ok(!matches(d("oak_slab", { type: "bottom" }), { name: "oak_slab", props: { type: "double" } }));
});
test("a finished and a stuck cell never hold up the build, second halves are not counted", () => {
  const bp = new Blueprint(3, 3, 3); bp.fill(0, 0, 0, 2, 0, 2, "stone"); bp.set(1, 1, 1, "iron_door", { half: "lower", facing: "east" }).set(1, 2, 1, "iron_door", { half: "upper", facing: "east" });
  const w = new Map(), at = (x, y, z) => w.get(`${x},${y},${z}`) || d0, d0 = f.of("air"), p = createProject({ id: 1, name: "t", bp, origin: { x: 0, y: 0, z: 0 }, registry });
  return p.survey(at).then(() => { assert.equal(p.cells.length, 10); for (const i of p.frontier().slice()) { const [x, y, z] = p.pos(i); w.set(`${x},${y},${z}`, f.of("stone")); p.look(i, at(x, y, z), at); }
    p.look(bp.at(1, 2, 1), d0, at); const door = p.frontier(); assert.equal(door.length, 1); for (let n = 0; n < 7; n++) p.failed(door[0], "no"); assert.equal(p.finished(), true); assert.equal(p.progress().stuck, 1); });
});
// A floor of single slabs, one with a chest on it, all built. Bots double a slab to climb from.
function floor() {
  const bp = new Blueprint(3, 2, 3), w = new Map(), at = (x, y, z) => f.of(...(w.get(`${x},${y},${z}`) || ["air"])), set = (x, y, z, ...b) => w.set(`${x},${y},${z}`, b), SLAB = "cobbled_deepslate_slab", bottom = { type: "bottom", waterlogged: "false" };
  bp.fill(0, 0, 0, 2, 0, 2, SLAB, bottom); bp.set(1, 1, 1, "chest", { facing: "north", type: "single", waterlogged: "false" }); for (const [i, b] of bp.blocks()) { const p = bp.xyz(i); set(p.x, p.y, p.z, b.name, b.props); }
  return { at, slab: (x, z, type) => set(x, 0, z, SLAB, { type, waterlogged: "false" }), chest: on => on ? set(1, 1, 1, "chest", { facing: "north", type: "single", waterlogged: "false" }) : set(1, 1, 1, "air"), start: () => createProject({ id: 1, name: "t", bp, origin: { x: 0, y: 0, z: 0 }, registry }) };
}
test("a slab doubled at the last moment is still made single again", async () => {
  const w = floor(), p = w.start(); await p.survey(w.at); assert.ok(p.finished());
  const over = p.raise(0, 0, 0), i = p.cellAt(0, 0, 0); assert.ok(!p.finished(), "not while a bot is doubling a slab");
  p.look(i, w.at(0, 0, 0), w.at); assert.ok(!p.finished());   // the server hasn't done it yet
  w.slab(0, 0, "double"); p.look(i, w.at(0, 0, 0), w.at); over(); over();
  assert.ok(!p.finished()); assert.deepEqual(p.frontier(), [i]);
  w.slab(0, 0, "bottom"); p.look(i, w.at(0, 0, 0), w.at); assert.ok(p.finished());
});
test("after a restart a doubled slab is put right, and one with a chest on it can stay", async () => {
  const w = floor(); w.slab(0, 0, "double"); w.slab(1, 1, "double");
  const p = w.start(); await p.survey(w.at); assert.deepEqual(p.frontier(), [p.cellAt(0, 0, 0)]); assert.ok(p.fine.has(p.cellAt(1, 0, 1)));
  w.chest(false); const q = w.start(); await q.survey(w.at); assert.ok(q.frontier().includes(q.cellAt(1, 0, 1)), "without the chest it is put right too");
});

test("the End: what fits there, one material for walls and tunnels, and the grinder far from the rest", () => {
  const plan = (site, ...types) => planner.build({ site, rooms: types.map(t => typeof t === "string" ? { type: t } : t) }, registry);
  assert.throws(() => plan("sky", "endgrinder"), /only works in the End/); assert.throws(() => plan("end", "mobtower"), /Enderman grinder/);
  const c = planner.validate({ site: "end" }, planner.DEFAULTS, registry); assert.equal(c.tunnel, c.wall); assert.equal(planner.validate({ site: "end", tunnel: "glass" }, { ...c, site: "end" }, registry).tunnel, "glass", "picked by hand");
  for (const [lure, low, high] of [["no endermite", 25, 32], ["endermite", 40, 60]]) for (const proof of ["both", "light"]) for (let turn = 0; turn < 4; turn++) {
    const bp = planner.build({ site: "end", proof, rooms: [{ type: "storage" }, { type: "endgrinder", options: { lure } }, { type: "furnace" }] }, registry).rotated(turn), check = spawn.check(bp, f, bp.way); assert.equal(check.unsafe.length, 0);
    const area = bp.areas.find(a => a.kind === "endgrinder").box, inside = ([x, , z]) => x >= area.x1 && x <= area.x2 && z >= area.z1 && z <= area.z2, doors = [...bp.blocks()].filter(([, w]) => /_trapdoor$/.test(w.name)).map(([i]) => bp.xyz(i)); assert.equal(doors.length, 8);
    const pad = spawn.openCells(spawn.gridOf(bp, f)).filter(p => inside(p) && p[1] === doors[0].y + 1); assert.ok(pad.length > 270, "endermen spawn on the pad"); assert.ok(pad.every(p => !check.light[bp.at(...p)]), "and it is dark");
    // The stand: a low ceiling, two blocks back from the shaft.
    const mid = { x: doors.reduce((s, d) => s + d.x, 0) / 8, z: doors.reduce((s, d) => s + d.z, 0) / 8 }, chest = [...bp.blocks()].filter(([i, w]) => w.name === "chest" && inside(Object.values(bp.xyz(i)))).map(([i]) => bp.xyz(i))[0], dx = Math.abs(chest.x - mid.x) === 2 ? Math.sign(chest.x - mid.x) : 0, dz = dx ? 0 : Math.sign(chest.z - mid.z), stand = { x: mid.x + dx * 3, y: 2, z: mid.z + dz * 3 };
    for (const y of [2, 3]) assert.ok(bp.isAir(stand.x, y, stand.z), "room to stand"); assert.ok(!bp.isAir(stand.x, 4, stand.z), "too low for an enderman");
    const far = pad.map(([x, y, z]) => Math.hypot(x - stand.x, y - stand.y + 0.5, z - stand.z)); assert.ok(Math.min(...far) > low && Math.max(...far) < high, `${Math.min(...far)}..${Math.max(...far)}`);
    // Nothing solid of the rest of the base within the 32 blocks an enderman jumps when it lands.
    const others = [...bp.blocks()].map(([i]) => bp.xyz(i)).filter(p => !inside([p.x, p.y, p.z]) && Math.abs(p.x - mid.x) <= 32 && Math.abs(p.z - mid.z) <= 32); assert.ok(others.length < 700, `only its own tunnel: ${others.length}`);
  }
});

test("a whole base for the End: compact, safe, and never too many villagers in a chunk", () => {
  const bp = planner.build(planner.validate({ site: "end", rooms: planner.everything("end") }, planner.DEFAULTS, registry), registry); assert.equal(bp.report.unsafe.length, 0); assert.ok(Math.max(bp.sx, bp.sz) < 200);
  const at = []; for (const a of bp.areas) if (/librarians|breeder/.test(a.kind)) for (let x = a.box.x1; x <= a.box.x2; x++) for (let z = a.box.z1; z <= a.box.z2; z++) { const w = bp.get(x, a.kind === "breeder" ? 2 : 1, z); if (a.kind === "breeder" ? w?.name === "white_bed" && w.props.part === "foot" : w?.name === "glass") at.push([x, z]); }   // a librarian's own floor is glass
  assert.equal(at.length, 3 * 46 + 9);
  for (let ox = 0; ox < 16; ox++) for (let oz = 0; oz < 16; oz++) { const n = new Map(); for (const [x, z] of at) { const k = `${(x + ox) >> 4},${(z + oz) >> 4}`; n.set(k, (n.get(k) || 0) + 1); } assert.ok(Math.max(...n.values()) <= 15, `${Math.max(...n.values())} villagers in one chunk`); }
});
test("no enderman can spawn or teleport into an End base, also before the lights burn", () => {
  const spawn = require("../src/spawn");
  for (const proof of ["both", "blocks", "light"]) {
    const bp = planner.build(planner.validate({ site: "end", proof, rooms: planner.everything("end") }, planner.DEFAULTS, registry), registry);
    // Teleport: three free blocks over something solid. Only the soil the sugar cane grows on has that.
    const room = ([x, , z]) => bp.areas.find(a => x >= a.box.x1 && x <= a.box.x2 && z >= a.box.z1 && z <= a.box.z2)?.kind || "tunnel";
    const land = spawn.landings(bp, f); assert.deepEqual([...new Set(land.map(room))], ["sugarcane"]); assert.ok(land.every(([x, y, z]) => bp.get(x, y - 1, z).name === "dirt")); assert.equal(land.length, bp.report.landings.length);
    // Spawn: with every light taken out, nothing but the grinder's own floor and the sugar cane's soil is left, roofs too.
    for (const [i, c] of bp.cells.entries()) if (/torch|lantern|glowstone/.test(bp.palette[c]?.name || "")) bp.cells[i] = 1;
    const grid = spawn.gridOf(bp, f), dark = spawn.check(bp, f, { blocks: true, light: false }).open.filter(([x, y, z]) => y + 2 >= bp.sy || [y + 1, y + 2].every(k => grid.d(x, k, z)?.empty !== false));
    assert.deepEqual([...new Set(dark.map(room))].filter(r => !/sugarcane|pumpkin|melon/.test(r)), [], JSON.stringify(dark.slice(0, 5)));
  }
  // Everything a player needs still fits: two free blocks in every tunnel and in front of every door.
  const bp = planner.build({ site: "end", rooms: [{ type: "storage", options: { length: 9 } }] }, registry), d = bp.doors[0]; for (const y of [2, 3]) assert.ok(bp.isAir(d.x, y, d.z)); assert.ok(!bp.isAir(d.x, 4, d.z)); assert.ok(bp.report.dim.length < 3);
});
test("rooms come in a useful order, and what nobody can get holds up only its own room", () => {
  const { rank } = require("../src/order"), room = (g, type, left, blocks = 200) => ({ g, type, name: type, left: new Map(Object.entries(left)), blocks });
  const l = [room(1, "bedroom", { white_bed: 4 }), room(2, "furnace", { furnace: 16 }), room(3, "storage", { chest: 48 }), room(4, "librarians", { glass: 200 }), room(5, "breeder", { white_bed: 9 }), room(6, "brewing", { brewing_stand: 6 })];
  const order = rank(l, { short: { cannot: ["brewing_stand"] } }).map(r => r.type); assert.equal(order[0], "storage"); assert.ok(order.indexOf("breeder") < order.indexOf("librarians")); assert.equal(order.at(-1), "brewing"); assert.ok(rank(l).every(r => r.why));
  assert.equal(rank([...l, room(7, "crops", { dirt: 80 })], { storage: true, short: { noFood: 2 } })[0].type, "crops");
  const bp = planner.build({ site: "sky", rooms: [{ type: "brewing" }, { type: "furnace" }] }, registry), p = createProject({ id: 1, name: "t", bp, origin: { x: 0, y: 0, z: 0 }, registry }), world = new Map(), at = (x, y, z) => f.of(world.get(`${x},${y},${z}`)?.name || "air", world.get(`${x},${y},${z}`)?.props);
  p.setOrder([2, 1]); p.setAbsent(["brewing_stand"]);
  for (let n = 0; n < 5000 && p.frontier().length; n++) for (const i of p.frontier()) { const q = p.pos(i), w = p.want(i); assert.notEqual(w.name, "brewing_stand"); world.set(q.join(","), w); if (w.props.half === "lower") world.set([q[0], q[1] + 1, q[2]].join(","), { name: w.name, props: { ...w.props, half: "upper" } }); p.look(i, at(...q), at); }
  for (const i of p.cells) p.look(i, at(...p.pos(i)), at);
  const [brewing, furnace] = p.rooms(); assert.ok(furnace.left.size === 0 && brewing.waiting && brewing.left.get("brewing_stand") === 6); assert.ok(!p.finished() && p.waits());
  p.setAbsent([]); assert.ok(p.frontier().some(i => p.want(i).name === "brewing_stand"));
});
test("a field's soil goes in with the floor and gets tilled later", () => {
  const bp = planner.build({ site: "end", rooms: [{ type: "breeder" }] }, registry), p = createProject({ id: 1, name: "t", bp, origin: { x: 0, y: 0, z: 0 }, registry }), soil = p.cells.filter(i => p.want(i).name === "farmland"); assert.ok(soil.length > 70);
  const i = soil[0], as = n => p.look(i, f.of(n, {}), () => f.of("air", {}));
  as("air"); assert.equal(p.phase(i), PHASE.frame); as("dirt"); assert.equal(p.phase(i), PHASE.soil); assert.notEqual(p.status[i], 1); as("air"); assert.equal(p.phase(i), PHASE.frame); as("grass_block"); assert.equal(p.phase(i), PHASE.soil);
});
