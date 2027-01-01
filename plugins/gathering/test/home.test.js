// Home without the Drop inventory plugin: real chest windows, tools and food from chests.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Vec3 } = require("vec3");
const { createWorld, VERSION } = require("./support/server");
const { loadPlugin, until } = require("./support/plugin");
const registry = require("prismarine-registry")(VERSION), Item = require("prismarine-item")(registry);
const make = (name, n = 1) => new Item(registry.itemsByName[name].id, n);
const T = { timeout: 120000 }, HOME = new Vec3(-40, 65, -40);

test("puts the haul into the listed chest and keeps tools, food and building blocks", T, async () => {
  const chest = Array(27).fill(null);
  const w = await createWorld({ size: 7, spawn: HOME, chests: { "-38,65,-40": chest }, build: ({ set }) => set(-38, 65, -40, "chest"),
    items: [[36, "iron_pickaxe"], [10, "diamond", 7], [11, "bread", 9], [12, "cobblestone", 64], [13, "cobblestone", 30], [14, "tuff", 5]] });
  const p = loadPlugin({ jobs: { 1: { resources: ["diamond"], homeAfter: 1, homePosition: HOME, dumpChests: [{ x: -38, y: 65, z: -40 }], explore: false } }, running: { 1: true } });
  p.join(w.bot); await until(() => chest.some(i => i?.name === "diamond"), 40000, "the diamonds"); await new Promise(r => setTimeout(r, 1500));
  const inside = chest.filter(Boolean).map(i => `${i.name} ${i.count}`).sort(); assert.deepEqual(inside, ["diamond 7"]);
  assert.deepEqual(w.slots.filter(Boolean).map(i => i.name).sort(), ["bread", "cobblestone", "cobblestone", "iron_pickaxe", "tuff"]);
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
test("a far work place and a home without a command: it asks for a flight, and at home for what that takes", T, async () => {
  const chest = Array(27).fill(null), w = await createWorld({ size: 7, spawn: HOME, chests: { "-38,65,-40": chest }, build: ({ set }) => set(-38, 65, -40, "chest"), items: [[36, "iron_pickaxe"], [10, "diamond", 7]] });
  const asked = []; w.bot.torikElytra = { trip: async (to, o) => { asked.push(["trip", to.x, o.interrupted()]); return false; }, supply: async o => { asked.push(["supply", o.interrupted()]); return false; } };
  const p = loadPlugin({ jobs: { 1: { resources: ["diamond"], where: "location", location: { x: 40, y: 65, z: 40 }, homeMethod: "walk", homeAfter: 1, homePosition: HOME, dumpChests: [{ x: -38, y: 65, z: -40 }], explore: false } }, running: { 1: true } });
  p.join(w.bot); await until(() => asked.some(a => a[0] === "trip" && a[1] === 40), 60000, "the way to work");
  const at = asked.findIndex(a => a[0] === "supply"); assert.ok(at >= 0 && at < asked.findIndex(a => a[1] === 40), JSON.stringify(asked)); assert.ok(asked.every(a => a[a.length - 1] === false)); await p.close(); w.close();
});
// full, on a roof close to the chest but out of its reach. That counts as home, so it never sent /home, gave up
// after a few tries from the same spot and stood still for hours. hold: what the first try does to the bot.
async function onTheRoof({ home = HOME, job = {}, chestWorks = true, first = () => {} } = {}) {
  const ROOF = new Vec3(-26, 90, -26), chest = HOME.offset(2, 0, 0);
  const w = await createWorld({ size: 7, spawn: ROOF, home, rtp: new Vec3(40, 65, 40), build: ({ fill }) => fill([-28, 89, -28], [-24, 89, -24], "stone"), items: [[36, "iron_pickaxe"], ...Array.from({ length: 35 }, (_, i) => [i < 27 ? 9 + i : 10 + i, "diamond", 64])] });
  const box = { diamond: 0 }, tries = [];
  const homeDump = { autoWhenFull: () => false, namedChest: () => "dumpchest", chestsNear: (bot, r) => chest.distanceTo(bot.entity.position) <= r ? [chest.clone()] : [],
    async dumpHere(bot, { dump }) {
      tries.push(bot.entity.position.clone()); if (tries.length === 1) first(bot);
      if (!chestWorks || chest.distanceTo(bot.entity.position) > 6) throw new Error('no chest named "dumpchest" within 16 blocks');
      for (const i of bot.inventory.items()) if (dump(i, i.slot)) { box[i.name] = (box[i.name] || 0) + i.count; w.slots[i.slot] = null; }
      w.sendSlots(); await new Promise(r => setTimeout(r, 200)); return { stored: 1, left: 0 };
    } };
  const p = loadPlugin({ jobs: { 1: { resources: ["diamond"], explore: false, teleportWaitSeconds: 0, fortuneCombine: false, ...job } }, running: { 1: true }, shared: { homeDump } }); p.join(w.bot);
  return { w, p, box, tries, homes: () => w.log.chat.filter(c => c === "/home").length, end: async () => { await p.close(); w.close(); } };
}
test("full on a roof near the chest: /home first, then it unloads and goes on", T, async () => {
  const { w, p, box, homes, end } = await onTheRoof({ job: { where: "rtp" } }); await until(() => box.diamond === 35 * 64, 60000, "the haul in the chest");
  assert.equal(homes(), 1); assert.ok(p.lines.some(l => /no chest named/.test(l.text) && /by \/home first/.test(l.text)));
  await until(() => w.log.chat.includes("/rtp"), 30000, "going back to work"); assert.equal(p.stored("gathering_running")[1], true); await end();
});
test("a chest that stays out of reach is reported and tried again now and then, for good", T, async () => {
  const { w, p, tries, homes, end } = await onTheRoof({ chestWorks: false, job: { fullRetries: 1 } });
  await until(() => p.lines.some(l => /can't be unloaded: no chest named .* Trying again in 10 minutes/.test(l.text)), 60000, "the report");
  assert.ok(tries.length >= 2); assert.ok(homes() >= 1); await new Promise(r => setTimeout(r, 3000));
  assert.equal(p.stored("gathering_running")[1], true); assert.equal((await p.job()).status, "waiting"); assert.ok(!w.log.chat.includes("/rtp"));
  // Asked to unload by hand, it doesn't wait for that.
  const n = tries.length; p.shared.gathering.dumpTrip(1, "test"); await until(() => tries.length > n, 50000, "another try"); await end();
});
test("a request ends when the bag is full and can't be emptied", T, async () => {
  const { p, end } = await onTheRoof({ chestWorks: false, job: { fullRetries: 0 } }); await until(() => p.job(), 5000);
  const r = await p.shared.gathering.collect(1, { item: "diamond", count: 5, where: "here", there: true, timeoutMs: 60000 }); assert.equal(r.ok, false); assert.match(r.message, /can't be unloaded/); await end();
});
test("no /home while Combat holds the bot, as when it hides from a trace", T, async () => {
  let free; const { w, box, tries, homes, end } = await onTheRoof({ first: bot => { bot.torikHold = new Promise(r => { free = () => { bot.torikHold = null; r(); }; }); } });
  await until(() => tries.length, 30000, "the first try"); await new Promise(r => setTimeout(r, 20000)); assert.equal(homes(), 0); assert.equal(tries.length, 1);
  free(); await until(() => box.diamond, 40000, "the haul in the chest"); assert.equal(homes(), 1); assert.ok(w.bot.entity); await end();
});
test("a /home that leads nowhere is no reason for a random teleport", T, async () => {
  const { w, p, tries, homes, end } = await onTheRoof({ home: null }); await until(() => tries.length >= 2, 70000, "another try");
  assert.ok(homes() >= 1); assert.ok(!w.log.chat.includes("/rtp"), w.log.chat.join()); assert.equal(p.stored("gathering_running")[1], true); await end();
});
