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
test("the breeding room with a second row of beds: just as safe, every bed with room over it, and one with nine stays as it was", () => {
  for (const [beds, z] of [[9, 18], [12, 20], [15, 20]]) for (const proof of ["both", "blocks", "light"]) {
    const bp = planner.build({ rooms: [{ type: "breeder", options: { beds } }], site: "end", proof }, registry), c = spawn.check(bp, f, bp.way), b = bp.areas[0].box; assert.equal(c.unsafe.length, 0, `${beds} ${proof}: ${c.unsafe.slice(0, 3)}`); assert.equal(bp.report.thirsty.length, 0);
    const l = [...bp.blocks()].filter(([, x]) => x.name === "white_bed").map(([i]) => bp.xyz(i)); assert.equal(l.length, beds * 2); for (const p of l) for (const y of [1, 2]) assert.ok(/^(air|.*torch)$/.test(bp.get(p.x, p.y + y, p.z)?.name || "air"));
    assert.equal(b.z2 - b.z1 + 1, z);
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
  const bp = planner.build(planner.validate({ site: "end", floors: 0, rooms: planner.everything("end") }, planner.DEFAULTS, registry), registry); assert.equal(bp.report.unsafe.length, 0); assert.ok(Math.max(bp.sx, bp.sz) < 200);
  const at = []; for (const a of bp.areas) if (/librarians|breeder/.test(a.kind)) for (let x = a.box.x1; x <= a.box.x2; x++) for (let z = a.box.z1; z <= a.box.z2; z++) { const w = bp.get(x, 1, z); if (a.kind === "breeder" ? w?.name === "white_bed" && w.props.part === "foot" : w?.name === "glass") at.push([x, z]); }   // a librarian's own floor is glass
  // A room with nothing but beds only gets young ones when it is fed: the plan counts 8 villagers in it at a time.
  const beds = at.splice(at.findIndex(([x, z]) => bp.areas.some(a => a.kind === "breeder" && x >= a.box.x1 && x <= a.box.x2 && z >= a.box.z1 && z <= a.box.z2)), 20); assert.equal(beds.length, 20); at.push(...beds.filter((_, i) => Math.floor(i * 8 / 20) !== Math.floor((i - 1) * 8 / 20))); assert.equal(at.length, 3 * 46 + 8);
  for (let ox = 0; ox < 16; ox++) for (let oz = 0; oz < 16; oz++) { const n = new Map(); for (const [x, z] of at) { const k = `${(x + ox) >> 4},${(z + oz) >> 4}`; n.set(k, (n.get(k) || 0) + 1); } assert.ok(Math.max(...n.values()) <= 15, `${Math.max(...n.values())} villagers in one chunk`); }
});
test("no enderman can spawn or teleport into an End base, also before the lights burn", () => {
  const spawn = require("../src/spawn");
  for (const proof of ["both", "blocks", "light"]) {
    const bp = planner.build(planner.validate({ site: "end", floors: 0, proof, rooms: planner.everything("end") }, planner.DEFAULTS, registry), registry);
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
  const bp = planner.build({ site: "end", rooms: [{ type: "breeder", options: { crop: "wheat" } }] }, registry), p = createProject({ id: 1, name: "t", bp, origin: { x: 0, y: 0, z: 0 }, registry }), soil = p.cells.filter(i => p.want(i).name === "farmland"); assert.ok(soil.length > 70);
  const i = soil[0], as = n => p.look(i, f.of(n, {}), () => f.of("air", {}));
  as("air"); assert.equal(p.phase(i), PHASE.frame); as("dirt"); assert.equal(p.phase(i), PHASE.soil); assert.notEqual(p.status[i], 1); as("air"); assert.equal(p.phase(i), PHASE.frame); as("grass_block"); assert.equal(p.phase(i), PHASE.soil);
});

// Blocks on no list are spots for mobs: the bots' own come down, somebody else's stay, and where nobody can tell the page asks.
test("blocks left lying about: the bots' own are found, others stay, and an old build only reports them", async () => {
  const { createProject } = require("../src/project"), { Blueprint } = require("../src/blueprint"), { facts } = require("../src/blocks"), reg = require("prismarine-registry")("26.1"), f = facts(reg);
  const blocks = new Map(), at = (x, y, z) => f.of(blocks.get(`${x},${y},${z}`) || "air"), set = (n, ...p) => blocks.set(p.join(), n); const bp = new Blueprint(5, 4, 5); bp.fill(0, 0, 0, 4, 0, 4, "stone_bricks");
  set("cobblestone", -2, 0, -2); set("end_stone", 7, 0, 7); let saved = null; const opt = { id: 1, name: "x", bp, origin: { x: 0, y: 0, z: 0 }, registry: reg, end: true };
  const p = createProject({ ...opt, before: { cols: [], had: [] }, onBefore: v => { saved = v; } }); p.note(at, 1, 1); p.note(at, -1, -1); p.note(at, -1, 3); p.note(at, 3, -1); assert.deepEqual(saved.had, ["-2,0,-2"]);
  set("cobblestone", 6, 2, 6); set("netherrack", -3, 1, 2); set("cobblestone", 8, 1, 1); p.others(8, 1, 1); set("oak_planks", 6, 3, 6);
  const again = createProject({ ...opt, before: saved }); assert.equal(await again.strays(at), 2); assert.deepEqual(again.tempList().map(String).sort(), ["-3,1,2", "6,2,6"]); assert.equal(again.doubtful().length, 0); assert.equal(await again.strays(at), 0);
  const old = createProject({ ...opt }); assert.equal(await old.strays(at), 0); assert.equal(old.tempCount(), 0); assert.equal(old.doubtful().length, 4); assert.equal(old.settle(true), 4); assert.equal(old.tempCount(), 4);
  const keep = createProject({ ...opt }); await keep.strays(at); keep.settle(false); await keep.strays(at); assert.equal(keep.doubtful().length, 0);
});
test("once a build was finished, what stands there without being on a list is asked about and never taken", async () => {
  const { createProject } = require("../src/project"), { Blueprint } = require("../src/blueprint"), { facts } = require("../src/blocks"), reg = require("prismarine-registry")("26.1"), f = facts(reg);
  const blocks = new Map(), at = (x, y, z) => f.of(blocks.get(`${x},${y},${z}`) || "air"), set = (n, ...p) => blocks.set(p.join(), n); const bp = new Blueprint(5, 4, 5); bp.fill(0, 0, 0, 4, 0, 4, "stone_bricks"); bp.fill(1, 1, 1, 3, 2, 3, "air");
  let saved = { cols: [], had: [], over: true }; const opt = { id: 1, name: "x", bp, origin: { x: 0, y: 0, z: 0 }, registry: reg, end: true, onBefore: v => { saved = v; } }; for (let x = 0; x < 5; x++) for (let z = 0; z < 5; z++) set("stone_bricks", x, 0, z);
  set("cobblestone", 7, 1, 1); set("cobblestone", 8, 1, 1); set("cobblestone", 2, 1, 2);   // a path somebody laid, and one in the room
  const p = createProject({ ...opt, before: saved, temps: [[-2, 1, -2]] }); set("cobblestone", -2, 1, -2); assert.equal(await p.strays(at), 0); assert.deepEqual(p.tempList().map(String), ["-2,1,-2"], "only what is on the list"); assert.deepEqual(p.doubtful().map(d => String(d.at)).sort(), ["7,1,1", "8,1,1"]);
  assert.equal(p.ownStray([2, 1, 2], at), false, "in the room as well"); for (const [x, z] of [[1, 1], [-1, -1], [-1, 1], [1, -1]]) p.note(at, x, z); assert.equal(saved.over, true); assert.deepEqual(saved.had.sort(), ["2,1,2", "7,1,1", "8,1,1"]); assert.equal(p.ownStray([2, 1, 2], at), false);
  set("cobblestone", 5, 1, 5); assert.equal(await p.strays(at), 1, "left by the bots since"); assert.ok(p.isTemp(5, 1, 5)); assert.equal(p.doubtful().length, 2, "still asked about");
});
test("others' blocks are only noted around the build, and a block a bot put there counts as its own only until it is gone", async () => {
  const { createProject } = require("../src/project"), { Blueprint } = require("../src/blueprint"), { facts } = require("../src/blocks"), reg = require("prismarine-registry")("26.1"), f = facts(reg);
  const blocks = new Map(), at = (x, y, z) => f.of(blocks.get(`${x},${y},${z}`) || "air"), set = (n, ...p) => blocks.set(p.join(), n); const bp = new Blueprint(5, 4, 5); bp.fill(0, 0, 0, 4, 0, 4, "stone_bricks"); let saved = null;
  const p = createProject({ id: 1, name: "x", bp, origin: { x: 0, y: 0, z: 0 }, registry: reg, end: true, before: { cols: [], had: ["900,1,900", "7,1,0"] }, onBefore: v => { saved = v; } }); p.others(500, 1, 500); assert.equal(saved, null); p.others(7, 1, 1); assert.deepEqual(saved.had, ["7,1,0", "7,1,1"]);
  p.note(at, 1, 1); p.ours.add(8, 1, 3); set("oak_planks", 8, 1, 3); assert.equal(await p.strays(at), 1, "of any kind, when a bot put it there"); p.dropTemp(8, 1, 3); p.ours.drop(8, 1, 3); assert.equal(await p.strays(at), 0, "somebody else's now");
  p.ours.add(8, 1, 0); set("chest", 8, 1, 0); assert.equal(await p.strays(at), 0, "never something with things in it");
});
test("the list of what isn't in the plan: whose each block is, and end stone only when it hangs by itself", async () => {
  const { createProject } = require("../src/project"), { Blueprint } = require("../src/blueprint"), { facts } = require("../src/blocks"), reg = require("prismarine-registry")("26.1"), f = facts(reg);
  const blocks = new Map(), at = (x, y, z) => f.of(blocks.get(`${x},${y},${z}`) || "air"), set = (n, ...p) => blocks.set(p.join(), n); const bp = new Blueprint(5, 4, 5); bp.fill(0, 0, 0, 4, 0, 4, "stone_bricks"); bp.fill(1, 1, 1, 3, 2, 3, "air"); for (let x = 0; x < 5; x++) for (let z = 0; z < 5; z++) set("stone_bricks", x, 0, z);
  for (let x = -6; x <= -4; x++) for (let z = -6; z <= 10; z++) set("end_stone", x, -6, z); set("end_stone", 7, 2, 7); set("cobblestone", 2, 1, 2); set("oak_planks", 6, 1, 0); set("chest", 6, 1, 1); set("cobblestone", 8, 1, 1); set("cobblestone", 9, 1, 1);
  const p = createProject({ id: 1, name: "x", bp, origin: { x: 0, y: 0, z: 0 }, registry: reg, end: true, before: { cols: ["0,0"], had: ["8,1,1"] }, temps: [[9, 1, 1]] }), e = await p.extras(at);
  assert.deepEqual(Object.fromEntries(e.list.map(x => [x.at.join(), `${x.name} ${x.whose}`])), { "7,2,7": "end_stone unknown", "2,1,2": "cobblestone unknown", "6,1,0": "oak_planks unknown", "6,1,1": "chest unknown", "8,1,1": "cobblestone others", "9,1,1": "cobblestone bots" }); assert.equal(e.unseen, 0); assert.equal(p.tempCount(), 1, "only looked");
  const free = e.list.find(x => x.whose === "unknown"); assert.ok(free); p.setLent([free.at]); assert.ok(!(await p.extras(at)).list.some(x => String(x.at) === String(free.at)), "lent to another plugin, also outside the plan"); assert.ok(p.spoken(...free.at));
});
test("a big build is shared out in pieces, and each says what it still takes", () => {
  const { createProject } = require("../src/project"), { Blueprint } = require("../src/blueprint"), { facts } = require("../src/blocks"), reg = require("prismarine-registry")("26.1"), f = facts(reg);
  const bp = new Blueprint(48, 2, 10); bp.fill(0, 0, 0, 47, 0, 9, "stone_bricks").fill(40, 1, 0, 47, 1, 9, "glass"); const p = createProject({ id: 1, name: "Hall", bp, origin: { x: 0, y: 0, z: 0 }, registry: reg }), of = new Map(); for (const i of p.cells) of.set(p.zone(i), (of.get(p.zone(i)) || 0) + 1);
  assert.equal(of.size, 3); const last = p.zone(p.cellAt(47, 0, 9)); assert.notEqual(last, p.zone(p.cellAt(0, 0, 9))); assert.equal(p.nameOf(last), "Hall");
  const left = () => Object.fromEntries(p.needsOf(last).map(x => [x.item, x.count])); assert.deepEqual(left(), { stone_bricks: 160, glass: 80 });
  p.look(p.cellAt(47, 0, 9), f.of("stone_bricks"), () => f.of("air")); assert.equal(left().stone_bricks, 159);
});
test("helper blocks count as over with as soon as nothing near them is left to build", () => {
  const { createProject } = require("../src/project"), { Blueprint } = require("../src/blueprint"), { facts } = require("../src/blocks"), reg = require("prismarine-registry")("26.1"), f = facts(reg);
  const bp = new Blueprint(60, 3, 5); bp.fill(0, 0, 0, 59, 0, 4, "stone_bricks"); const at = (x, y, z) => f.of(y === 0 && x < 45 ? "stone_bricks" : y === 0 ? "air" : x === 3 || x === 40 ? "cobblestone" : "air");
  const p = createProject({ id: 1, name: "x", bp, origin: { x: 0, y: 0, z: 0 }, registry: reg, temps: [[3, 1, 2], [40, 1, 2]] }); for (const i of p.cells) p.look(i, at(...p.pos(i)), at);
  assert.ok(p.frontier().length); assert.deepEqual(p.spare().map(String), ["3,1,2"]);
  // Nobody has what is left to place: then nothing waits for that spot, and the second one can go too.
  const q = createProject({ id: 1, name: "x", bp, origin: { x: 0, y: 0, z: 0 }, registry: reg, temps: [[3, 1, 2], [40, 1, 2]] }); for (const i of q.cells) q.look(i, at(...q.pos(i)), at);
  assert.deepEqual(q.spare(n => n !== "stone_bricks").map(String).sort(), ["3,1,2", "40,1,2"]);
});
test("a room that can wait: nothing is built or fetched for it, the build is done without it, and later it comes back", async () => {
  const { createProject } = require("../src/project"), { facts } = require("../src/blocks"), store = require("../src/store"), f = facts(registry), bp = planner.build({ site: "end", rooms: [{ type: "storage" }, { type: "workshop" }] }, registry); let t = 1000;
  const p = createProject({ id: 1, name: "t", bp, origin: { x: 0, y: 0, z: 0 }, registry, now: () => t }), room = p.rooms().find(r => r.type === "workshop"), n = new Map(p.cells.map(i => [p.pos(i).join(), i])), at = (x, y, z) => { const i = n.get(`${x},${y},${z}`); return i === undefined || p.group(i) === room.g ? f.of("air", {}) : f.of(p.want(i).name, p.want(i).props); };
  await p.survey(at); const needs = () => { t += 5000; return p.needs(); }, open = () => p.frontier().filter(i => p.group(i) === room.g).length;
  assert.ok(needs().length && open()); p.setAside([room.g]); assert.deepEqual(needs().filter(x => x.group === room.g), []); assert.equal(open(), 0); assert.ok(p.rooms().find(r => r.g === room.g).aside); assert.ok(p.finished());
  p.setAside([]); assert.ok(needs().length && open()); assert.ok(!p.finished());
  assert.deepEqual(store.validate({ later: ["pumpkin", "melon", "pumpkin"] }, {}, registry).later, ["pumpkin", "melon"]); assert.throws(() => store.validate({ later: ["castle"] }, {}, registry), /room types/);
});
test("the compact storage room: every size safe, every chest open and in its place, with its jobs by the door", () => {
  for (const site of ["end", "sky", "underground"]) for (const length of [1, 6, 7, 16]) for (const tiers of [2, 4]) for (const aisles of [2, 5]) {
    const bp = planner.build({ site, rooms: [{ type: "storage", options: { length, tiers, aisles } }] }, registry), c = spawn.check(bp, f, bp.way), name = `${site} ${length} ${tiers} ${aisles}`, jobs = {};
    assert.equal(c.unsafe.length, 0, name); assert.equal(bp.report.dim.length, 0, name); if (site === "end") assert.equal(bp.report.landings.length, 0, name);
    let halves = 0; for (const [i, w] of bp.blocks()) if (w.name === "chest") {
      const { x, y, z } = bp.xyz(i), up = bp.get(x, y + 1, z), d = { north: [1, 0], south: [-1, 0], east: [0, 1], west: [0, -1] }[w.props.facing], k = w.props.type === "left" ? 1 : -1, o = bp.get(x + d[0] * k, y, z + d[1] * k), front = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] }[w.props.facing]; halves++;
      assert.ok(up.name === "air" || up.name === "chest" || /torch$/.test(up.name) || (/_slab$/.test(up.name) && up.props.type === "bottom"), `${name}: ${up.name} on a chest`); assert.equal(o.name, "chest"); assert.notEqual(o.props.type, w.props.type); assert.equal(o.props.facing, w.props.facing);
      const side = (X, dir) => !w.props.facing.match(/north|south/) || bp.isAir(X + dir, y, z) || /torch/.test(bp.get(X + dir, y, z).name), low = Math.min(x, x + d[0] * k), open = bp.isAir(x + front[0], y, z + front[1]) || side(low, -1) || side(low + 1, 1); assert.ok(open, `${name}: nobody gets at the chest ${x} ${y} ${z}`);
    }
    for (const c of bp.areas[0].chests) { jobs[c.role] = (jobs[c.role] || 0) + 1; assert.equal(bp.get(c.x, c.y, c.z).name, "chest"); } assert.deepEqual(jobs, { dropoff: 6, trash: 2, bringto: 2, food: 2 }, name); assert.ok(halves >= length * 4 + 12, `${name}: ${halves}`);
  }
});
test("a plan from before the compact room keeps its rows along the walls; a new one gets the compact room", () => {
  const was = planner.validate({ site: "end", rooms: [{ type: "storage", options: { length: 9, tiers: 2, aisles: 1, container: "chest" } }] }, planner.DEFAULTS, registry); assert.equal(was.rooms[0].options.layout, "one row along each wall");
  for (const options of [{}, { aisles: 2 }, { length: 9 }]) assert.equal(planner.validate({ rooms: [{ type: "storage", options }] }, planner.DEFAULTS, registry).rooms[0].options.layout, "close together");
  assert.equal(planner.build(was, registry).areas[0].chests, undefined);
});
test("what stood around a build is noted anew where a new room makes it reach further", () => {
  const { regrown } = require("../src/project"), was = { x1: 10, x2: 40, y1: 60, y2: 66, z1: 10, z2: 20 }, before = { cols: ["0,0", "1,0", "2,0", "2,1"], had: ["12,60,12"] };
  assert.deepEqual(regrown(before, was, { ...was, x2: 70 }), { cols: ["0,0", "1,0"], had: ["12,60,12"] }); assert.deepEqual(regrown(before, was, { ...was, y2: 70 }).cols, []); assert.deepEqual(regrown(before, was, was), before);
});
test("a room added to a base that stands moves nothing, turned any way, more than once", () => {
  for (const [site, turn] of [["end", 1], ["sky", 2], ["underground", 0], ["end", 3]]) {
    const conf = planner.validate({ site, floors: 0, rooms: [{ type: "storage", options: { length: 9, tiers: 2, aisles: 1, container: "chest" } }, { type: "bedroom" }, { type: "furnace" }] }, planner.DEFAULTS, registry); const first = planner.build(conf, registry), dim = first.report.dim.length; let bp = store.unpack(store.pack(first.rotated(turn)));
    for (const type of ["storage", "furnace"]) {
      const made = planner.addRoom(bp, { type }, conf, registry, turn), next = store.unpack(store.pack(made.bp)), dx = next.entrance.x - bp.entrance.x, dz = next.entrance.z - bp.entrance.z, open = new Set(next.openings.map(String)); let changed = 0;
      for (const [i, w] of bp.blocks()) { const p = bp.xyz(i), n = next.get(p.x + dx, p.y, p.z + dz); if (!open.has(String([p.x + dx, p.y, p.z + dz])) && !(n && matches(n, w))) changed++; }
      assert.ok(changed <= 1, `${site} ${type}: ${changed}`); assert.ok(next.openings.length <= 24); assert.equal(next.areas.length, bp.areas.length + 1); assert.equal(next.groups.length, bp.groups.length + 1); assert.ok(next.report.dim.length <= dim, "no new dark spot");
      if (type === "storage") for (const c of next.areas.at(-1).chests) assert.equal(next.get(c.x, c.y, c.z).name, "chest");
      bp = next;
    }
  }
  assert.throws(() => planner.addRoom(planner.build({ rooms: [{ type: "bedroom" }] }, registry), { type: "breeder" }, planner.validate({ rooms: [{ type: "bedroom" }] }, planner.DEFAULTS, registry), registry), /villager/i);
});
// Whoever trades there puts stones in front of villagers, moves job blocks and opens trapdoors.
test("a finished hall belongs to its villagers: only its floor, walls and roof are still looked after", async () => {
  const bp = planner.build({ site: "end", rooms: [{ type: "librarians", options: { villagers: 8 } }, { type: "bedroom" }] }, registry), g = bp.areas.findIndex(a => a.kind === "librarians") + 1, w = new Map(), k = (...p) => p.join(), air = f.of("air", {}), at = (x, y, z) => w.get(k(x, y, z)) || air, cols = [];
  for (let a = -2; a < 8; a++) for (let b = -2; b < 8; b++) cols.push(`${a},${b}`);
  for (const [i, b] of bp.blocks()) { const p = bp.xyz(i); w.set(k(p.x, p.y, p.z), f.of(b.name, b.props)); }
  const make = given => { const p = createProject({ id: 1, name: "T", bp, origin: { x: 0, y: 0, z: 0 }, registry, before: { cols, had: [] }, end: true }); if (given) p.setGiven([g]); return p; };
  const all = make(false); await all.survey(at); assert.ok(all.rooms()[g - 1].done && all.complete(g)); assert.equal(all.theirs().length, 0);
  const front = [...bp.blocks()].filter(([i, b]) => /_trapdoor$/.test(b.name) && bp.group[i] === g).map(([i]) => { const p = bp.xyz(i); return [p.x, p.y, p.z]; }); assert.equal(front.length, 8);
  front.forEach(([x, y, z], n) => { w.set(k(x, y - 1, z), f.of(n % 2 ? "cobblestone" : "lectern", {})); w.set(k(x, y, z), f.of("oak_trapdoor", { ...at(x, y, z).props, open: "true" })); });
  const old = make(false); await old.survey(at); assert.ok(!old.rooms()[g - 1].done);   // so it would be put right
  const p = make(true); await p.survey(at); assert.equal(await p.strays(at), 0); assert.equal(p.tempCount(), 0); assert.ok(p.rooms()[g - 1].done && p.finished()); assert.equal(p.theirs().length, 1); assert.equal(p.roomFor(front[0])?.g, g);
  const b = bp.areas[g - 1].box, [i] = [...bp.blocks()].find(([i, x]) => bp.group[i] === g && x.name === "cobbled_deepslate" && bp.xyz(i).y === b.y1 + 2), hole = bp.xyz(i);
  w.delete(k(hole.x, hole.y, hole.z)); await p.survey(at); assert.ok(!p.finished()); assert.equal(p.theirs().length, 0);   // a hole in the wall: they come in for that
});
test("a crew on its own builds its furnace room and then a crafting table right after the first storage room", () => {
  const { rank } = require("../src/order"), room = (g, type, left) => ({ g, type, name: type, left: new Map(Object.entries(left)), blocks: 300 }), l = [room(1, "librarians", { glass: 90, lectern: 12 }), room(2, "workshop", { loom: 1 }), room(3, "furnace", { furnace: 16 }), room(4, "storage", { chest: 40 }), room(5, "breeder", { glass: 60 })], types = s => rank(l, s).map(r => r.type);
  assert.deepEqual(types({ ovens: false, bench: false }).slice(0, 3), ["storage", "furnace", "workshop"]); assert.equal(types({ storage: true, ovens: false, bench: false })[0], "furnace"); const f = o => rank(l, { storage: true, ...o }).find(r => r.type === "furnace").score; assert.ok(f({}) < f({ ovens: false }) - 20);
});
test("a wall block among the build's own wall is its own, also when a changed plan wants something else there; a lone one isn't", () => {
  const { createProject } = require("../src/project"), { Blueprint } = require("../src/blueprint"), { facts } = require("../src/blocks"), reg = require("prismarine-registry")("26.1"), f = facts(reg);
  const bp = new Blueprint(7, 5, 3); bp.fill(0, 0, 1, 6, 4, 1, "stone_bricks"); bp.set(2, 2, 1, "glass"); bp.set(5, 4, 0, "glass"); const blocks = new Map(), at = (x, y, z) => f.of(blocks.get(`${x},${y},${z}`) || "air"); for (let x = 0; x < 7; x++) for (let y = 0; y < 5; y++) blocks.set(`${x},${y},1`, "stone_bricks"); blocks.set("5,4,0", "stone_bricks");
  const p = createProject({ id: 1, name: "x", bp, origin: { x: 0, y: 0, z: 0 }, registry: reg, end: true }); for (let i = 0; i < bp.cells.length; i++) if (bp.cells[i]) p.look(i, at(...p.pos(i)), at);
  assert.equal(p.ownWall([2, 2, 1], f.of("stone_bricks")), true); assert.equal(p.ownWall([5, 4, 0], f.of("stone_bricks")), false, "only one beside it"); assert.equal(p.ownWall([2, 2, 1], f.of("diamond_block")), false); assert.equal(p.ownWall([2, 2, 1], f.of("chest")), false);
});
test("the floor under the dump chests is planned red and under the output chest green, in every base, turned too, with nothing beside it that a redstone block would switch", () => {
  const colors = require("../src/colors");
  for (const site of ["sky", "ground", "end"]) for (const turn of [0, 1]) {
    const bp = planner.build({ rooms: ["storage", "furnace", "anvil", "crops", "librarians"].filter(t => ROOMS[t]).map(type => ({ type })), site }, registry).rotated(turn), l = colors.spots(bp), role = i => { const p = bp.xyz(i); return bp.areas.flatMap(a => a.chests || []).find(c => c.x === p.x && c.y === p.y + 1 && c.z === p.z)?.role; };
    assert.deepEqual(l.map(x => `${x.color} ${role(x.i)}`).sort(), ["green bringto", "green bringto", "red dropoff", "red dropoff"], site);
    for (const x of l) { const p = bp.xyz(x.i); for (const [a, b, c] of [[1, 0, 0], [-1, 0, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) assert.doesNotMatch(bp.get(p.x + a, p.y + b, p.z + c)?.name || "", /piston|lamp|door|hopper|rail|redstone|repeater|comparator|dispenser|dropper|observer/); }
    assert.equal(colors.paint(bp, l, { red: "redstone_block", green: "green_terracotta" }), 4); assert.equal(colors.spots(bp).length, 0); assert.equal(colors.under(bp).size, 4);
    const back = store.unpack ? store.unpack(store.pack(bp)) : null; if (back) assert.equal(colors.under(back).size, 4, "also after it was saved");
  }
  assert.equal(colors.choose("green", 2, { stock: n => n === "lime_wool" ? 2 : 0, possible: () => true }), "lime_wool", "what lies there first"); assert.equal(colors.choose("green", 2, { possible: n => n === "moss_block" }), "moss_block"); assert.equal(colors.choose("red", 2), null);
});
