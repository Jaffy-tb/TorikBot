// A chest doesn't open under a whole block. Live (2026-12-30) the floors and walls of the rooms above lay on 140 of the 1,134
// chest blocks of the storage room, a dump chest among them, while the test of the room by itself was fine.
const test = require("node:test"), assert = require("node:assert"), registry = require("prismarine-registry")(process.env.TEST_VERSION || "26.1");
const planner = require("../src/planner"), lids = require("../src/lids"), spawn = require("../src/spawn"), store = require("../src/store"), { facts } = require("../src/blocks"), { createProject } = require("../src/project"), { begun, before } = require("./support/begun"), f = facts(registry);
const KINDS = ["furnace", "workshop", "bedroom", "anvil", "breeder", "trading", "librarians", "crops", "sugarcane", "pumpkin", "cactus", "enchanting", "mobfarm", "brewing"];
const roomsFor = site => KINDS.map(type => ({ type })).filter(r => { try { planner.validate({ rooms: [r], site }, planner.DEFAULTS, registry); return true; } catch { return false; } });
const count = bp => { let n = 0; for (const [, w] of bp.blocks()) if (/^(trapped_)?chest$/.test(w.name)) n++; return n; };
const said = l => l.slice(0, 5).map(p => `${p.name} at ${p.x} ${p.y} ${p.z}`).join(", ");
for (const site of ["end", "sky", "ground", "underground"]) test(`every chest of a whole base can be opened, with the rooms above it: ${site}`, () => {
  const others = roomsFor(site); assert.ok(others.length >= 8, `${others.length} kinds of rooms`);
  for (const floors of [0, 2, 3, 4]) for (const [length, aisles, tiers] of [[6, 3, 2], [14, 6, 4], [24, 6, 2]]) for (const grow of floors ? ["up", "both"] : ["up"]) {
    const name = `${site}, ${floors} floors, storage ${length} x ${aisles}, ${grow}`, conf = { site, floors, grow, rooms: [{ type: "storage", options: { length, aisles, tiers } }, ...others] };
    const bp = planner.build(planner.validate(conf, planner.DEFAULTS, registry), registry), shut = lids.shut(bp, f); assert.equal(shut.length, 0, `${name}: ${said(shut)}`); assert.equal(spawn.check(bp, f, bp.way).unsafe.length, 0, name);
    // Only what lay on the chests is another block now: no chest went for it, and it is no darker.
    if (floors && grow === "up") { const old = before(conf); assert.ok(lids.shut(old, f).length > 0, `${name}: it would be there without`); assert.equal(count(bp), count(old), name); assert.ok(bp.report.dim.length <= old.report.dim.length, name); }
  }
});
test("a room added on top later leaves every chest open too, turned any way", () => {
  for (const [site, turn] of [["end", 1], ["ground", 2], ["sky", 0]]) {
    const conf = planner.validate({ site, floors: 4, rooms: [{ type: "storage", options: { length: 10, aisles: 4 } }, { type: "furnace" }] }, planner.DEFAULTS, registry); let bp = store.unpack(store.pack(planner.build(conf, registry).rotated(turn)));
    for (const type of ["bedroom", "workshop", "anvil", "crops", "trading"]) {
      const chests = count(bp); bp = store.unpack(store.pack(planner.addRoom(bp, { type }, conf, registry, turn).bp)); const shut = lids.shut(bp, f); assert.equal(shut.length, 0, `${site} ${type}: ${said(shut)}`); assert.ok(count(bp) >= chests);
    }
  }
});
test("a plan from before gets slabs over its chests, and nothing else in it changes", () => {
  const conf = { site: "end", floors: 4, rooms: [{ type: "storage", options: { length: 14, aisles: 6 } }, ...roomsFor("end")] }, bp = store.unpack(store.pack(before(conf).rotated(1))), was = bp.cells.slice(), unsafe = spawn.check(bp, f, bp.way).unsafe.length, shut = lids.shut(bp, f), at = new Set(shut.map(p => p.i)); assert.ok(shut.length > 20);
  assert.equal(lids.adopt(bp, f, "cobbled_deepslate"), shut.length); assert.equal(lids.shut(bp, f).length, 0); assert.equal(lids.adopt(bp, f, "cobbled_deepslate"), 0);
  for (let i = 0; i < was.length; i++) if (was[i] !== bp.cells[i]) assert.ok(at.has(i)); assert.equal(bp.openings.length, shut.length, "the bots may take the old ones out");
  for (const p of shut) assert.match(bp.get(p.x, p.y, p.z).name, /^(cobbled_deepslate_slab|glass)$/); assert.ok(spawn.check(bp, f, bp.way).unsafe.length <= unsafe, "no new spot for mobs");
});
test("glass where something needs a whole block to hold on to; soil stays and the chest goes; the chests by the door always stay", () => {
  const { Blueprint } = require("../src/blueprint"), make = () => { const b = new Blueprint(6, 5, 3); b.set(1, 1, 1, "chest", { facing: "north", type: "left" }).set(2, 1, 1, "chest", { facing: "north", type: "right" }); return b; };
  const run = b => { const r = lids.free(b, f, { wall: "stone", slab: "stone_slab", put: (x, y, z, n, p) => b.set(x, y, z, n, p) }); assert.equal(lids.shut(b, f).length, 0); return r; };
  let b = make(); b.set(1, 2, 1, "stone").set(1, 3, 1, "rail", { shape: "north_south" }).set(2, 2, 1, "stone").set(3, 2, 1, "wall_torch", { facing: "east" }); assert.deepEqual(run(b), { swapped: 2, gone: 0 }); assert.equal(b.get(1, 2, 1).name, "glass"); assert.equal(b.get(2, 2, 1).name, "glass");
  b = make(); b.set(1, 2, 1, "stone").set(1, 3, 1, "stone").set(2, 2, 1, "glass"); assert.deepEqual(run(b), { swapped: 1, gone: 0 }); assert.equal(b.get(1, 2, 1).name, "stone_slab");
  b = make(); b.set(1, 2, 1, "dirt"); assert.deepEqual(run(b), { swapped: 0, gone: 2 }); assert.equal(b.get(1, 2, 1).name, "dirt"); assert.equal(b.get(2, 1, 1).name, "stone_slab");
  b = make(); b.areas.push({ chests: [{ x: 1, y: 1, z: 1, role: "dropoff" }] }); b.set(1, 2, 1, "dirt"); run(b); assert.equal(b.get(1, 1, 1).name, "chest");
});
test("a slab over a chest that was doubled to climb from is made single again, also with a wall on it", async () => {
  const { Blueprint } = require("../src/blueprint"), b = new Blueprint(3, 4, 3); for (const x of [0, 1, 2]) for (const z of [0, 1, 2]) b.set(x, 0, z, "stone"); b.set(1, 1, 1, "chest", { facing: "north", type: "single" }).set(1, 2, 1, "stone_slab", { type: "bottom" }).set(1, 3, 1, "stone").set(0, 1, 1, "stone").set(0, 2, 1, "stone_slab", { type: "bottom" }).set(0, 3, 1, "stone");
  const p = createProject({ id: 1, name: "t", bp: b, origin: { x: 0, y: 0, z: 0 }, registry }), at = (x, y, z) => { const w = b.get(x, y, z); return !w ? f.of("air") : f.of(w.name, y === 2 ? { type: "double", waterlogged: "false" } : w.props); };
  await p.survey(at); const todo = p.frontier().map(i => p.pos(i).join()); assert.deepEqual(todo, ["1,2,1"], "the one beside it may stay as it is");
});
// Three chests of a storage room stayed shut for as long as the rest was being built.
test("a slab doubled over a chest to climb from is made single again while the rest still goes on, once no pillar stands on it", async () => {
  const { Blueprint } = require("../src/blueprint"), b = new Blueprint(5, 5, 3); for (let x = 0; x < 5; x++) for (const z of [0, 1, 2]) b.set(x, 0, z, "stone"); b.set(1, 1, 1, "chest", { facing: "north", type: "single" }).set(1, 2, 1, "stone_slab", { type: "bottom" }).set(4, 1, 1, "stone").set(4, 2, 1, "stone").set(4, 3, 1, "stone");
  let t = 1000; const p = createProject({ id: 1, name: "t", bp: b, origin: { x: 0, y: 0, z: 0 }, registry, now: () => t }), is = new Map(), at = (x, y, z) => { const o = is.get(`${x},${y},${z}`), w = b.get(x, y, z); return o ? f.of(...o) : !w || x === 4 && y > 1 ? f.of("air") : f.of(w.name, w.props); }, look = (x, y, z) => p.look(b.at(x, y, z), at(x, y, z), at), open = () => p.frontier().map(i => p.pos(i).join());
  await p.survey(at); assert.ok(!open().includes("1,2,1")); const over = p.raise(1, 2, 1); is.set("1,2,1", ["stone_slab", { type: "double", waterlogged: "false" }]); look(1, 2, 1); p.addTemp(1, 3, 1); t += 60000; assert.ok(!open().includes("1,2,1"), "it is still climbing"); over();
  t += 60000; assert.ok(!open().includes("1,2,1"), "a pillar stands on it"); p.dropTemp(1, 3, 1); t += 6000; assert.deepEqual(open().filter(x => x === "1,2,1"), ["1,2,1"]); assert.ok(open().length > 1, "the rest isn't done"); is.delete("1,2,1"); look(1, 2, 1); assert.ok(!open().includes("1,2,1"));
});
for (const part of [1, 0.5]) test(`bots swap the blocks over the chests of a base that ${part < 1 ? "is half built" : "stands"}`, { timeout: 150000 }, async () => {
  let r; const need = x => x.left === 0; r = await begun({ rooms: [{ type: "storage" }, { type: "furnace" }, { type: "workshop" }, { type: "bedroom" }, { type: "anvil" }, { type: "breeder" }], bots: 4, ms: 120000, part, stop: true });
  assert.ok(r.was > 10); assert.equal(r.swapped, r.was); assert.ok(need(r), `${r.left} of ${r.was} left after ${r.took} ms: ${JSON.stringify(r.wrong.slice(0, 5))} ${JSON.stringify(r.project.progress().problems)}`);
});
