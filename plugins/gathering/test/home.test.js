// Home without the Drop inventory plugin: real chest windows, tools and food from chests.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Vec3 } = require("vec3");
const { createWorld, VERSION } = require("./support/server");
const { loadPlugin, until } = require("./support/plugin");
const registry = require("prismarine-registry")(VERSION), Item = require("prismarine-item")(registry);
const make = (name, n = 1) => new Item(registry.itemsByName[name].id, n);
const T = { timeout: 90000 }, HOME = new Vec3(-40, 65, -40);

test("puts the haul into the listed chest and keeps tools, food and building blocks", T, async () => {
  const chest = Array(27).fill(null);
  const w = await createWorld({ size: 7, spawn: HOME, chests: { "-38,65,-40": chest }, build: ({ set }) => set(-38, 65, -40, "chest"),
    items: [[36, "iron_pickaxe"], [10, "diamond", 7], [11, "bread", 9], [12, "cobblestone", 64], [13, "cobblestone", 30], [14, "tuff", 5]] });
  const p = loadPlugin({ jobs: { 1: { resources: ["diamond"], homeAfter: 1, homePosition: HOME, dumpChests: [{ x: -38, y: 65, z: -40 }], explore: false } }, running: { 1: true } });
  p.join(w.bot); await until(() => chest.some(i => i?.name === "diamond"), 40000, "the diamonds"); await new Promise(r => setTimeout(r, 1500));
  const inside = chest.filter(Boolean).map(i => `${i.name} ${i.count}`).sort(); assert.deepEqual(inside, ["cobblestone 30", "diamond 7", "tuff 5"]);
  assert.deepEqual(w.slots.filter(Boolean).map(i => i.name).sort(), ["bread", "cobblestone", "iron_pickaxe"]);
  assert.deepEqual(p.stored("gathering_home_landing")[1], { x: -39, y: 65, z: -39 });
  await p.close(); w.close();
});
test("takes a pickaxe and food out of a home chest", T, async () => {
  const chest = Array(27).fill(null); chest[2] = make("diamond_pickaxe"); chest[4] = make("bread", 20); chest[5] = make("rotten_flesh", 64);
  const w = await createWorld({ size: 7, spawn: HOME, chests: { "-38,65,-40": chest }, build: ({ set }) => set(-38, 65, -40, "chest"), items: [[10, "diamond", 7]] });
  const p = loadPlugin({ jobs: { 1: { resources: ["diamond"], homeAfter: 1, homePosition: HOME, dumpChests: [{ x: -38, y: 65, z: -40 }], explore: false } }, running: { 1: true } });
  p.join(w.bot); await until(() => w.slots.some(i => i?.name === "diamond_pickaxe") && w.slots.some(i => i?.name === "bread"), 60000, "pickaxe and bread");
  assert.ok(!w.slots.some(i => i?.name === "rotten_flesh")); await p.close(); w.close();
});
test("asked to unload by Drop inventory: the promise settles, also when the job stops", T, async () => {
  const chest = Array(27).fill(null);
  const w = await createWorld({ size: 7, spawn: HOME, chests: { "-38,65,-40": chest }, build: ({ set }) => set(-38, 65, -40, "chest"), items: [[36, "iron_pickaxe"], [10, "diamond", 7]] });
  const p = loadPlugin({ jobs: { 1: { resources: ["diamond"], homePosition: HOME, dumpChests: [{ x: -38, y: 65, z: -40 }], explore: false } }, running: { 1: true } });
  p.join(w.bot); await until(async () => (await p.job())?.status === "waiting", 10000);
  const r = await p.shared.gathering.dumpTrip(1, "test"); assert.equal(r.ok, true); assert.equal(r.left, 0);
  const again = p.shared.gathering.dumpTrip(1); await p.call("POST", "/gathering/1/stop"); assert.equal(typeof (await again).ok, "boolean");
  await p.close(); w.close();
});
test("fetches the highest Fortune, never Silk Touch, a cursed one or a kit's", T, async () => {
  const { createBase } = require("../src/base"), { createTools } = require("../src/tools"), { resolve } = require("../src/catalog"), { complete } = require("../src/settings");
  const e = (...l) => ({ enchants: l.map(([name, lvl]) => ({ name, lvl })) }), row = (id, desc) => ({ chest: { id, x: id, y: 64, z: 0 }, slot: 0, count: 1, desc });
  const stock = { netherite_pickaxe: [row(1, e(["silk_touch", 1], ["fortune", 9])), row(2, e(["fortune", 4]))], diamond_pickaxe: [row(3, e(["fortune", 7])), row(4, e(["fortune", 9], ["vanishing_curse", 1]))], iron_pickaxe: [row(5, e(["fortune", 12]))] };
  const slots = Array(46).fill(null); slots[36] = { slot: 36, name: "diamond_pickaxe", count: 1, type: registry.itemsByName.diamond_pickaxe.id, enchants: [{ name: "fortune", lvl: 3 }] };
  const bot = { registry, inventory: { slots }, entity: { position: HOME } }, taken = [], put = [];
  const lib = { enchants: { list: (b, l) => l, of: (b, i) => i.enchants || [] }, trade: { chests: { takeFromNetwork: async (b, o) => { taken.push([o.item, o.chests[0].id]); return { got: 1 }; }, putIntoNetwork: async (b, o) => { put.push(o.item); return {}; } } } };
  const others = new Proxy({ storage: () => ({ sources: i => stock[i] || [] }) }, { get: (o, k) => o[k] || (() => null) }), run = { check() {}, rethrow() {} };
  const base = createBase({ bot, id: 1, run, cfg: complete({}), store: { landing: () => null }, chestList: () => [], others, lib, goals: {}, legs: {}, tools: createTools({ bot, enchants: lib.enchants }), speed: {}, say() {}, log() {} });
  await base.restockTools(resolve(registry, ["diamond"])); assert.deepEqual(taken, [["diamond_pickaxe", 3]]); assert.deepEqual(put, ["diamond_pickaxe"]);
});
test("doesn't go to the anvil for Fortune books that are already used up", async () => {
  const { createBase } = require("../src/base"), { complete } = require("../src/settings");
  let seen = { at: Date.now() - 60000, books: [{ level: 4 }, { level: 4 }] }, made = 0, stored = 0, message = null;
  const slots = Array(46).fill(null), bot = { registry, inventory: { slots }, experience: { level: 50 }, entity: { position: HOME } };
  const anvil = { running: () => true, combineReady: () => ({ level: 4, target: 5, cost: 10 }), makeOn: () => { made++; return { promise: Promise.resolve(message ? { status: "failed", message } : { status: "done" }), stop() {} }; } };
  const lib = { trade: { books: { key: n => String(n).toLowerCase(), enchantNamer: () => null, storedEnchants: i => [i] }, chests: { indexRows: () => stored ? [{ count: stored, item: { name: "Fortune", level: 4 } }] : [] } } };
  const others = new Proxy({ anvil: () => anvil }, { get: (o, k) => o[k] || (() => null) }), combining = { id: null };
  const run = { check() {}, rethrow() {}, race: p => p };
  const base = createBase({ bot, id: 1, run, cfg: complete({}), db: {}, combining, setStatus() {}, store: { landing: () => null, anvilSeen: () => seen, enchantments: () => undefined }, chestList: () => [], others, lib, goals: {}, legs: {}, tools: {}, speed: {}, say() {}, log() {} });
  await base.combineBooks(); assert.equal(made, 1, "two books make one, not four"); assert.match(base.combineState(), /fewer than two/);
  stored = 2; assert.equal(typeof base.combineState(), "object", "two more came into storage"); stored = 0;
  seen = { at: Date.now() + 1000, books: [{ level: 4 }, { level: 4 }] }; assert.equal(typeof base.combineState(), "object", "a fresh look at the chest");
  message = "not enough Fortune books yet"; await base.combineBooks(); assert.equal(made, 2); assert.match(base.combineState(), /fewer than two/);
});
