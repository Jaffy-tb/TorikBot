// The way to the Nether: portals in a made-up block world, and what a bot decides with what it carries.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Vec3 } = require("vec3");
const { goals } = require("mineflayer-pathfinder");
const registry = require("prismarine-registry")("1.21.11");
const catalog = require("../src/catalog"), { createPortal } = require("../src/portal"), { createNether } = require("../src/nether"), { createRun } = require("../src/run"), { complete, apply } = require("../src/settings");

const key = p => `${p.x},${p.y},${p.z}`;
function world(rock = "stone") {
  const set = new Map(), OPEN = /^(air|nether_portal|fire)$/;
  const at = p => { const name = set.get(key(p)) || rock; return { name, position: p, type: registry.blocksByName[name].id, boundingBox: OPEN.test(name) ? "empty" : "block" }; };
  const isOpen = b => OPEN.test(b.name), isSolid = b => !isOpen(b) && b.name !== "lava";
  const terrain = { at, isOpen, isSolid, isLoose: b => b.name === "gravel", harmful: b => /fire|portal/.test(b.name), isWater: () => false, isLava: b => b.name === "lava", safeToOpen: b => ![[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].some(d => at(b.position.offset(...d)).name === "lava"), standable: p => isOpen(at(p)) && isOpen(at(p.offset(0, 1, 0))) && isSolid(at(p.offset(0, -1, 0))), waterShare: () => 0 };
  const finder = { findBlocks: (_, { matching, point, maxDistance }) => [...set].filter(([, n]) => matching.includes(registry.blocksByName[n].id)).map(([k]) => new Vec3(...k.split(",").map(Number))).filter(p => p.distanceTo(point) <= maxDistance) };
  return { terrain, finder, put: (p, n) => set.set(key(p), n) };
}
const FROM = new Vec3(0, 40, 0);
function bot(items = {}) { return { registry, game: { dimension: "overworld", minY: -64 }, entity: { position: FROM.offset(0.5, 0, 0.5) }, inventory: { slots: [], items: () => Object.entries(items).map(([name, count]) => ({ name, count })) }, recipesFor: () => [], chat() {} }; }
function portals(w, b = bot()) { return createPortal({ bot: b, run: createRun(), legs: { mayEdit: () => true, mayPlace: () => true }, terrain: w.terrain, finder: w.finder, goals, worldOf: () => "overworld" }); }

test("what is only found in the Nether is known, and nothing else is looked for there", () => {
  const w = n => catalog.resolve(registry, [n]).world || null;
  for (const n of ["quartz", "glowstone_dust", "soul_sand", "netherrack", "ancient_debris", "crimson_stem"]) assert.equal(w(n), "the_nether", n);
  for (const n of ["diamond", "gravel", "obsidian", "raw_gold", "oak_log"]) assert.equal(w(n), null, n);
});
test("trips are on by default, and the command is checked like the others", () => {
  assert.equal(complete({}).nether, true); assert.equal(apply(complete({}), { nether: false, netherCommand: "/warp nether" }).netherCommand, "/warp nether");
  assert.throws(() => apply(complete({}), { netherCommand: "warp" }), e => e.status === 400);
});
test("a portal goes into solid rock, never beside lava, under gravel or into the open", () => {
  const w = world(); for (const y of [0, 1]) w.put(FROM.offset(0, y, 0), "air");
  const plan = portals(w).spotHere(FROM); assert.ok(plan); assert.equal(plan.frame.length, 10); assert.equal(new Set([...plan.frame, ...plan.inside].map(key)).size, 16); assert.ok(plan.inside.every(p => p.distanceTo(FROM) < 4));
  for (const what of ["lava", "gravel", "air"]) { const v = world(); for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) v.put(FROM.offset(x, 3, z), what); assert.equal(portals(v).spotHere(FROM), null, what); }
});
test("a frame that went out is found again, one with a hole in it isn't", () => {
  const w = world(), p = portals(w), plan = p.spotHere(FROM); for (const c of plan.inside) w.put(c, "air"); for (const c of plan.frame) w.put(c, "obsidian");
  assert.ok(plan.frame.slice(0, 2).some(c => c.equals(p.dark(plan.foot)))); assert.equal(p.find(), null);
  for (const c of plan.inside) w.put(c, "nether_portal"); assert.ok(p.find()); assert.equal(p.find().y, plan.foot.y);
  for (const c of plan.inside) w.put(c, "air"); w.put(plan.frame[4], "stone"); assert.equal(p.dark(plan.foot), null);
});

// One bot with these things in its bag, at a fresh place by /rtp unless the config says otherwise.
function traveller(items, { cfg = {}, canWork = false, seen = [], random = async () => true } = {}) {
  const b = bot(items), w = world(), said = [], lib = { finder: w.finder, teleport: { missing: (_, c) => c === "/gone" } };
  for (const p of seen) w.put(p, "nether_portal");
  const n = createNether({ bot: b, run: createRun(), cfg: complete(cfg), lib, legs: { mayEdit: () => true, mayPlace: () => true, walkFar: async () => { said.push("walk"); throw new Error("no way"); }, walk: async () => { throw new Error("no way"); } }, terrain: w.terrain, goals,
    burrow: { footing: () => FROM }, tools: { canWork: () => canWork }, memory: {}, say: t => said.push(t), log() {}, setStatus() {}, handling: {}, digger: {}, turnstile: {},
    trips: { random: async () => { said.push("/rtp"); return random(); }, still: async c => { said.push(c); if (c === "/nether") b.game.dimension = "the_nether"; }, settle: async () => {} }, base: { nearHome: () => false }, store: { portals: () => [], addPortal() {}, dropPortal() {}, isOver: () => false, setOver() {} } });
  return { n, said, b };
}
test("what is missing for a portal is said before the bot goes anywhere, in words Base building acts on", async () => {
  // plugins/building/src/alone.js makes the thing that is named here.
  const NAMED = /\bneeds an? (flint and steel|\w+ (?:pickaxe|shovel|axe|hoe))\b/;
  for (const [items, what] of [[{}, "flint and steel"], [{ obsidian: 10 }, "flint and steel"], [{ flint_and_steel: 1, obsidian: 9 }, "diamond pickaxe"]]) {
    const { n, said } = traveller(items); await assert.rejects(n.travel(), e => NAMED.exec(e.message)?.[1] === what); assert.deepEqual(said, []);
  }
});
test("with a lighter and the right pickaxe it goes for obsidian, away from the base first", async () => {
  const { n, said } = traveller({ flint_and_steel: 1, obsidian: 3 }, { canWork: true }); assert.equal(await n.travel(), "obsidian"); assert.deepEqual(said, ["/rtp"]);
  assert.equal(await n.travel(), "obsidian"); assert.deepEqual(said, ["/rtp"], "not another teleport while it is out there already");
});
test("the server's own command goes first, and one the server lacks isn't sent", async () => {
  const a = traveller({}, { cfg: { netherCommand: "/nether" } }); assert.equal(await a.n.travel(), "there"); assert.deepEqual(a.said.slice(0, 1), ["/nether"]);
  const b = traveller({}, { cfg: { netherCommand: "/gone" } }); await assert.rejects(b.n.travel(), /flint and steel/); assert.deepEqual(b.said, []);
});
test("a lit portal in sight needs no obsidian and no lighter", async () => {
  const p = FROM.offset(9, 0, 0), { n, said } = traveller({}, { seen: [p, p.offset(0, 1, 0), p.offset(0, 2, 0)] });
  assert.equal(n.way(), true); await assert.rejects(n.travel(), /flint and steel/); assert.equal(said[0], "walk", "it tried that one first");
});
test("the real armour isn't junk while a piece of gold is worn for the piglins", () => {
  const { sortOut } = require("../src/pack"), slots = []; const b = { registry, inventory: { slots, items: () => slots.filter((i, k) => i && k > 8) } }, put = (slot, name) => { slots[slot] = { slot, name, count: 1, type: registry.itemsByName[name].id }; };
  const kind = () => sortOut(b, { cfg: complete({}), wanted: new Set(["quartz"]), secured: new Set() }).get(20);
  put(20, "diamond_boots"); put(8, "golden_boots"); assert.notEqual(kind(), "junk"); put(8, "netherite_boots"); assert.equal(kind(), "junk");
});
test("who went over to the Nether, and in which world the home was seen, outlives a restart", () => {
  const { createStore } = require("../src/settings"), rows = new Map(), db = { prepare: q => ({ get: k => rows.has(k) ? { value: rows.get(k) } : undefined, run: (...a) => { const [k, v] = a.length > 1 ? a : ["?", a[0]]; rows.set(k, v); } }) }, a = createStore(db);
  a.setOver(3, true); assert.equal(createStore(db).isOver(3), true); assert.equal(createStore(db).isOver(4), false); a.setOver(3, false); assert.equal(createStore(db).isOver(3), false);
  a.setLanding(3, { x: 1, y: 2, z: 3 }, "the_nether"); assert.equal(createStore(db).landing(3).world, "the_nether"); a.setLanding(3, { x: 1, y: 2, z: 3 }); assert.equal(createStore(db).landing(3).world, undefined);
});
