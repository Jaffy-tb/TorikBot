// The plans: every room and every way of spawnproofing is checked block by block with the game's
// own spawning rules, and schematics are read back exactly.
const test = require("node:test"), assert = require("node:assert"), zlib = require("node:zlib");
const nbt = require("prismarine-nbt"), registry = require("prismarine-registry")("26.1");
const { ROOMS } = require("../src/rooms"), planner = require("../src/planner"), files = require("../src/files"), spawn = require("../src/spawn"), store = require("../src/store"), world = require("../src/world");
const { facts } = require("../src/blocks"), { Blueprint, matches } = require("../src/blueprint"), { createProject } = require("../src/project"), place = require("../src/place");
const f = facts(registry), all = Object.keys(ROOMS);

for (const proof of ["both", "blocks", "light"]) test(`no normal mob can spawn in any room (${proof})`, () => {
  for (const type of all) for (const site of ["sky", "underground"]) {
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
