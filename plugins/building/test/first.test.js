// the blocks over the chests of a base that was begun waited behind every room that came first, and all other
// chests of the storage room waited behind them.
const test = require("node:test"), assert = require("node:assert"), registry = require("prismarine-registry")(process.env.TEST_VERSION || "26.1"), { Blueprint } = require("../src/blueprint"), { createProject } = require("../src/project"), { facts } = require("../src/blocks"), bag = require("../src/bag"), { rank } = require("../src/order"), f = facts(registry);
const O = { x: 0, y: 0, z: 0 };
// Two rooms of stone floor side by side; the second has a chest with a wall block on it.
function two(over = {}) {
  const b = new Blueprint(24, 5, 12); b.group = new Uint8Array(b.cells.length); b.groups = [{ name: "tunnel" }, { name: "Bedroom" }, { name: "Storage room" }];
  for (let x = 0; x < 24; x++) for (let z = 0; z < 12; z++) for (const y of [0, 1]) { b.set(x, y, z, "stone_bricks"); b.group[b.at(x, y, z)] = x < 12 ? 1 : 2; }
  b.set(20, 2, 5, "chest", { facing: "north", type: "single" }).set(20, 3, 5, "stone_brick_slab", { type: "bottom" }); for (const y of [2, 3]) b.group[b.at(20, y, 5)] = 2;
  for (const p of over.air || []) b.set(...p, "air");
  const p = createProject({ id: 1, name: "t", bp: b, origin: O, registry, ...over }), there = new Map(), at = (x, y, z) => { const o = there.get(`${x},${y},${z}`); if (o) return f.of(o[0], o[1] || {}); const w = b.get(x, y, z); return x >= 12 && w && !(y < 2 && z > 8) ? f.of(w.name, w.props) : f.of("air", {}); };
  return { b, p, there, at };
}
test("what keeps a chest shut goes first, whatever room is on top of the list", async () => {
  const { p, there, at } = two(); there.set("20,3,5", ["cobbled_deepslate"]); await p.survey(at); p.setOrder([1, 2], 1);
  const l = p.frontier(), i = p.cellAt(20, 3, 5); assert.equal(l.filter(x => x === i).length, 1); assert.ok(p.ahead(i) <= p.FIRST); assert.ok(l.length > 40, "and the room that comes first is worked on as well");
  there.set("20,3,5", ["stone_brick_slab", { type: "bottom" }]); p.look(i, at(20, 3, 5), at); assert.ok(!p.frontier().includes(i)); assert.equal(p.ahead(i), 0);
});
test("a wall that misses a block or two is closed before anything else, whatever room is on top of the list", async () => {
  const { p, there, at } = two(); there.set("14,1,3", ["air"]); await p.survey(at); const l = [...Array(3)].map((_, k) => p.cellAt(12 + k, 1, 9)), hole = p.cellAt(14, 1, 3); p.setOrder([1, 2], 1);
  assert.ok(!p.frontier().includes(hole), "thirty more blocks are missing in that room: it is no opened wall"); assert.ok(l.every(i => p.ahead(i) > p.FIRST || !p.ahead(i)));
  for (let x = 12; x < 24; x++) for (let z = 9; z < 12; z++) for (const y of [0, 1]) { there.set(`${x},${y},${z}`, ["stone_bricks"]); p.look(p.cellAt(x, y, z), at(x, y, z), at); }
  const f = p.frontier(); assert.equal(f.filter(i => i === hole).length, 1); assert.ok(p.ahead(hole) <= p.FIRST); assert.ok(f.length > 40, "and the room that comes first is worked on as well");
  there.set("14,1,3", ["stone_bricks"]); p.look(hole, at(14, 1, 3), at); assert.ok(!p.frontier().includes(hole)); assert.equal(p.ahead(hole), 0);
});
test("without a chest there it waits its turn", async () => {
  const { p, there, at } = two(); there.set("20,3,5", ["cobbled_deepslate"]); there.set("20,2,5", ["air"]); await p.survey(at); p.setOrder([1, 2], 1); assert.ok(!p.frontier().includes(p.cellAt(20, 3, 5)));
});
test("a helper block in the place of something else is the bots' own when it hangs on nothing but the build", async () => {
  const { p, there, at } = two({ end: true }); there.set("15,2,5", ["cobblestone"]); await p.survey(at);
  const own = two({ end: true, before: { cols: ["0,0", "1,0"], had: ["18,1,4"] } }); own.there.set("18,1,4", ["cobblestone"]); own.there.set("18,1,6", ["cobblestone"]); own.there.set("18,1,2", ["gold_block"]); await own.p.survey(own.at);
  assert.ok(own.p.ownStray([18, 1, 6], own.at)); assert.ok(!own.p.ownStray([18, 1, 4], own.at), "it stood there before they began"); assert.ok(!own.p.ownStray([18, 1, 2], own.at), "no helper block");
  own.there.set("19,1,6", ["bricks"]); own.p.look(own.p.cellAt(19, 1, 6), own.at(19, 1, 6), own.at); assert.ok(!own.p.ownStray([18, 1, 6], own.at), "beside something somebody built");
  const left = two({ end: true, clear: false }); left.there.set("18,1,6", ["cobblestone"]); await left.p.survey(left.at); assert.ok(!left.p.ownStray([18, 1, 6], left.at), "asked to leave everything alone");
});
test("helper blocks on no list that hang together are the bots' own too, and are taken for helper blocks again", async () => {
  const pile = [[18, 1, 5], [18, 2, 5], [18, 3, 5], [17, 3, 5]], make = async (o, more) => { const x = two({ end: true, air: pile, ...o }); for (const p of pile) x.there.set(p.join(), ["cobblestone"]); more?.(x); await x.p.survey(x.at); return x; }, on = x => x.p.tempList().filter(t => pile.some(p => p.join() === t.join())).length, known = { cols: ["0,0", "1,0"], had: [] };
  const own = await make({ before: known }); assert.equal(own.p.want(own.p.cellAt(18, 2, 5)).name, "air"); assert.equal(on(own), 4); assert.equal(own.p.progress().toClear, 0);
  assert.equal(on(await make({ before: { ...known, had: ["17,3,5"] } })), 0, "one of them was there before"); assert.equal(on(await make({ before: known }, x => x.there.set("16,3,5", ["bricks"]))), 0, "somebody built on it");
  const hang = [[18, 3, 5], [18, 2, 5]], air = async before => { const x = two({ end: true, before, air: hang }); for (const p of hang) x.there.set(p.join(), ["cobblestone"]); await x.p.survey(x.at); return x.p.tempList().length; }; assert.equal(await air(known), 2, "in the air"); 
});
test("the page gets the place of a step that is stuck", async () => {
  const { p, at } = two(); await p.survey(at); const i = p.cellAt(18, 1, 6); p.blocked(i, { name: "gold_block" }); assert.deepEqual(p.progress().problems, [{ why: "gold block is in the way", count: 1, at: [[18, 1, 6]] }]);
});
test("the log names what went, how many, and why", () => {
  const gone = [{ name: "oak_log", count: 64 }, { name: "oak_log", count: 10 }, { name: "raw_iron", count: 5 }, { name: "gravel", count: 64 }];
  assert.equal(bag.told(gone, { need: n => n === "oak_log" ? 640 : 0, keep: new Set(["raw_iron"]) }), "74 oak log (more than the build takes now); 5 raw iron (of use, but there was no room for it); 64 gravel (of no use here)");
});
test("the first crop farm comes early: after a place to keep things and the furnaces, before the halls; the second one still after them", () => {
  const room = (g, type, left = {}) => ({ g, type, name: type, left: new Map(Object.entries(left)), blocks: 600 }), l = rank([room(1, "storage", { chest: 9 }), room(2, "trading", { stone: 99 }), room(3, "furnace", { glass: 200 }), room(4, "crops", { potato: 300, dirt: 300 }), room(5, "crops", { carrot: 300, dirt: 300 }), room(6, "breeder", { white_bed: 9 }), room(7, "bedroom", { white_bed: 9 })], { ovens: false }).map(r => r.g);
  assert.deepEqual(l.slice(0, 3), [1, 3, 4]); assert.ok(l.indexOf(5) > l.indexOf(2));
});
test("what a farm is planted with is looked for while its walls go up", async () => {
  const b = new Blueprint(6, 4, 6); b.group = new Uint8Array(b.cells.length); b.groups = [{ name: "tunnel" }, { name: "Crop farm" }]; b.areas = [{ name: "Crop farm", kind: "crops", box: { x1: 0, y1: 0, z1: 0, x2: 5, y2: 3, z2: 5 } }];
  for (let x = 0; x < 6; x++) for (let z = 0; z < 6; z++) { b.set(x, 0, z, "stone_bricks").set(x, 1, z, "farmland", { moisture: "7" }).set(x, 2, z, "potatoes", { age: "7" }); for (const y of [0, 1, 2]) b.group[b.at(x, y, z)] = 1; }
  const p = createProject({ id: 1, name: "t", bp: b, origin: O, registry }); await p.survey(() => f.of("air", {})); const s = p.steps(); assert.equal(s.find(x => x.item === "potato").phase, s.find(x => x.item === "stone_bricks").phase); assert.equal(p.frontier().some(i => p.want(i).name === "potatoes"), false, "planted it is at the end all the same");
});

test("a leftover block in the shaft of a grinder is tried three more times before it stays, one elsewhere in it is not", async () => {
  const planner = require("../src/planner"), bp = planner.build(planner.validate({ rooms: [{ type: "endgrinder", options: {} }], site: "end" }, planner.DEFAULTS, registry), registry), p = createProject({ id: 1, name: "t", bp, origin: O, registry, end: true, before: { cols: ["0,0"], had: [] } });
  const { spotsOf } = require("../src/spots"), k = bp.areas.findIndex(a => a.kind === "endgrinder"), b = bp.areas[k].box, { shaft } = spotsOf({ type: "endgrinder", box: b, door: bp.doors[k] }, []), s = [shaft.x, shaft.y + 10, shaft.z], pad = [b.x1 + 2, b.y2 - 1, b.z1 + 2];
  assert.ok(p.vital(...s)); assert.ok(!p.vital(...pad)); for (const q of [s, pad]) p.addTemp(...q);
  assert.equal(p.leave(...pad), true); assert.ok(!p.isTemp(...pad)); for (let n = 0; n < 3; n++) { assert.equal(p.leave(...s), false); assert.ok(p.isTemp(...s), "it stays on the list"); } assert.equal(p.leave(...s), true); assert.ok(!p.isTemp(...s)); assert.equal(p.behind().length, 2);
  const i = p.cellAt(shaft.x, shaft.y + 12, shaft.z); assert.equal(p.want(i).name, "air"); for (let n = 0; n < 3; n++) assert.equal(p.giveUp(i, "no"), false); assert.equal(p.inTheWay().length, 0); assert.equal(p.giveUp(i, "no"), true); assert.deepEqual(p.inTheWay(), [p.pos(i)], "told, so that the grinder doesn't count");
});
