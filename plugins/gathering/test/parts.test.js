const { test } = require("node:test");
const assert = require("node:assert/strict");
const registry = require("prismarine-registry")("26.1");
const catalog = require("../src/catalog");
const pack = require("../src/pack");
const { createRun } = require("../src/run");
const { complete } = require("../src/settings");
const { createDigger } = require("../src/digger");

test("words become blocks", () => {
  const b = w => catalog.resolve(registry, [w]).blocks;
  assert.deepEqual(b("diamond"), ["diamond_ore", "deepslate_diamond_ore"]);
  assert.deepEqual(b("gold"), ["gold_ore", "deepslate_gold_ore", "nether_gold_ore"]);
  assert.deepEqual(b("iron_ore"), ["iron_ore", "deepslate_iron_ore"]);
  assert.deepEqual(b("netherite"), ["ancient_debris"]); assert.deepEqual(b("quartz"), ["nether_quartz_ore"]);
  assert.deepEqual(b("lapis_lazuli"), b("lapis")); assert.deepEqual(b("oak"), ["oak_log"]); assert.deepEqual(b("crimson"), ["crimson_stem"]);
  assert.deepEqual(b("cobble"), ["stone", "cobblestone"]);
  assert.ok(b("wood").includes("cherry_log") && b("wood").includes("warped_stem") && !b("wood").some(n => /stripped/.test(n)));
  assert.ok(b("raw_iron").includes("deepslate_iron_ore"));
  const t = catalog.resolve(registry, ["diamond", "nonsense"]); assert.equal(t.unknown.length, 1); assert.ok(t.items.has("diamond") && t.items.has("diamond_ore"));
  assert.deepEqual(catalog.resolve(registry, ["diamond", "iron"]).band, { low: -64, high: 72, best: -58 });
  assert.equal(catalog.resolve(registry, ["diamond", "sand"]).band, null);
  assert.deepEqual(b("cobbled_deepslate"), ["deepslate", "cobbled_deepslate"]); for (const w of ["deepslate", "cobbled_deepslate"]) assert.ok(catalog.resolve(registry, [w]).layer.best < 0); for (const w of ["stone", "sand", "diamond"]) assert.equal(catalog.resolve(registry, [w]).layer, null);
  assert.equal(catalog.canGather(registry, "cobblestone"), true); assert.equal(catalog.canGather(registry, "diamond_sword"), false);
});

const bag = list => { const slots = Array(46).fill(null); for (const [slot, name, count, more] of list) slots[slot] = { slot, name, count, stackSize: 64, type: registry.itemsByName[name].id, ...more }; return { registry, inventory: { slots } }; };
const rules = (cfg, wanted, more = {}) => ({ cfg: complete({ onlyWanted: false, ...cfg }), wanted: new Set(wanted), secured: new Set(), ...more });
test("the inventory is sorted into keep, haul, key items and junk", () => {
  const bot = bag([[9, "cobblestone", 64], [10, "cobblestone", 64], [11, "cobblestone", 1], [12, "diamond", 5], [13, "iron_pickaxe", 1], [14, "granite", 20], [15, "bread", 10], [16, "rotten_flesh", 64], [17, "tripwire_hook", 1, { customName: "Vote Key" }], [18, "raw_copper", 3], [19, "raw_gold", 5], [20, "oak_sapling", 5], [21, "granite", 3, { customName: "Trophy" }]]);
  const c = pack.sortOut(bot, rules({}, ["diamond"], { secured: new Set(["raw_copper"]) }));
  assert.deepEqual([...c].sort((a, b) => a[0] - b[0]).map(x => x[1]), ["keep", "junk", "junk", "haul", "keep", "junk", "keep", "junk", "key", "secured", "find", "junk", "find"]);
});
test("storage's limits decide over the junk list: short of it goes home, over it is junk", () => {
  const bot = bag([[9, "cobbled_deepslate", 64], [10, "cobbled_deepslate", 64], [11, "cobbled_deepslate", 64], [12, "raw_gold", 5], [13, "tuff", 9], [14, "cobblestone", 9]]);
  const room = n => ({ cobbled_deepslate: 100, raw_gold: 0, cobblestone: -5 })[n] ?? null, kinds = more => [...pack.sortOut(bot, rules({ keepBlocks: 0 }, ["diamond"], more))].map(x => x[1]);
  assert.deepEqual(kinds({ room }), ["filler", "filler", "junk", "junk", "junk", "junk"]);
  assert.deepEqual(kinds({ room, wanted: new Set(["cobblestone", "raw_gold"]) }), ["filler", "filler", "junk", "haul", "junk", "haul"]);
  assert.deepEqual(kinds(), ["junk", "junk", "junk", "find", "junk", "junk"]);
});
test("only what was asked for goes home, also with settings from before that rule", () => {
  const bot = bag([[9, "cobblestone", 64], [10, "cobblestone", 9], [11, "coal", 30], [12, "diamond", 5], [13, "iron_pickaxe", 1], [14, "raw_gold", 20], [15, "bread", 10], [16, "beef", 3], [17, "tripwire_hook", 1, { customName: "Vote Key" }], [18, "raw_iron", 30], [19, "raw_iron", 5], [20, "bone", 5], [21, "granite", 3, { customName: "Trophy" }], [22, "totem_of_undying", 1]]);
  const old = { cfg: complete({ resources: ["diamond"] }), wanted: new Set(["diamond"]), secured: new Set(), room: () => 5000 }, kinds = r => [...pack.sortOut(bot, r)].sort((a, b) => a[0] - b[0]).map(x => x[1]);
  assert.deepEqual(kinds(old), ["keep", "junk", "junk", "haul", "keep", "junk", "keep", "keep", "key", "junk", "junk", "junk", "find", "keep"]);
  // A request for coal while 30 raw iron of the bot's own job were on board: those go home, more don't.
  assert.deepEqual(kinds({ ...old, wanted: new Set(["coal"]), secured: new Set(["raw_iron"]), securedMost: () => 30 }).slice(2, 11), ["haul", "junk", "keep", "junk", "keep", "keep", "key", "secured", "junk"]);
});
test("raw food that gets cooked goes home once the bot has something ready to eat", () => {
  const list = [[9, "potato", 64], [10, "potato", 64], [11, "potato", 64], [12, "potato", 38], [13, "beef", 3]], raw = n => ["potato", "beef"].includes(n), kinds = (l, more) => [...pack.sortOut(bag(l), rules({ onlyWanted: true }, ["diamond"], more))].sort((a, b) => a[0] - b[0]).map(x => x[1]);
  assert.deepEqual(kinds([...list, [14, "cooked_beef", 32]], { raw }), ["haul", "haul", "haul", "haul", "haul", "keep"]);
  assert.deepEqual(kinds(list, { raw }), Array(5).fill("keep"), "nothing else to eat"); assert.deepEqual(kinds([...list, [14, "cooked_beef", 32]]), Array(6).fill("keep"), "without Auto eat's cooking");
});
test("of picked-up gear only the best ordinary piece stays, and nothing special goes", () => {
  const worn = [{ type: "damage", data: 40 }], bot = bag([[9, "bow", 1, { components: worn }], [10, "bow", 1], [11, "bow", 1, { components: worn }], [12, "golden_sword", 1], [13, "diamond_sword", 1], [14, "iron_sword", 1, { customName: "Old Friend" }],
    [15, "iron_helmet", 1], [16, "crossbow", 1], [17, "stone_pickaxe", 1], [18, "stone_pickaxe", 1], [19, "golden_boots", 1], [20, "iron_boots", 1], [21, "bow", 1, { components: [{ type: "enchantments", data: {} }] }], [22, "fishing_rod", 1]]);
  bot.inventory.slots[5] = { name: "netherite_helmet", count: 1, slot: 5 };
  const kinds = cfg => [...pack.sortOut(bot, { cfg: complete({ resources: ["diamond"], ...cfg }), wanted: new Set(["diamond"]), secured: new Set() })].filter(x => x[1] !== "keep").map(x => x[0]).sort((a, b) => a - b);
  assert.deepEqual(kinds({}), [9, 10, 11, 12, 13, 15, 19]); assert.deepEqual(kinds({ keepItems: ["bow", "diamond_sword"] }), [12, 15, 19]); assert.deepEqual(kinds({ onlyWanted: false }), []);
});
test("junk list: text around a star, and an empty list means nothing is junk", () => {
  assert.ok(pack.onList(["*_sapling", "a.b"], "oak_sapling") && !pack.onList(["*_sapling", "a.b"], "sapling_x") && !pack.onList(["a.b"], "axb"));
  assert.ok(!pack.onList([], "stone")); assert.deepEqual(complete({ junkItems: [] }).junkItems, []); assert.ok(complete({}).junkItems.includes("cobbled_deepslate"));
});
test("single building blocks all over are not the kept 64; a request's blocks are never held back", () => {
  const singles = bag(Array.from({ length: 20 }, (_, i) => [9 + i, "cobblestone", 1]));
  assert.equal([...pack.sortOut(singles, rules({}, ["cobblestone"])).values()].filter(v => v === "keep").length, 1);
  const c = pack.sortOut(singles, rules({}, ["cobblestone"], { deliver: new Set(["cobblestone"]) }));
  assert.ok([...c.values()].every(v => v === "haul"));
});
test("full means no free slot and no room on a wanted stack", () => {
  const all = Array.from({ length: 36 }, (_, i) => [9 + i, "granite", 64]);
  assert.equal(pack.isFull(bag(all), new Set(["diamond"])), true);
  all[0] = [9, "diamond", 3]; assert.equal(pack.isFull(bag(all), new Set(["diamond"])), false);
});

test("an interruption unwinds what is waiting, and only what the moment allows gets through", async () => {
  const run = createRun();
  const p = run.pause(10000); run.signal("danger", "lava");
  await assert.rejects(p, e => e.kind === "danger"); assert.equal(run.take().message, "lava"); run.check();
  await run.during("home", async () => { run.signal("health"); run.check(); run.signal("yield"); assert.throws(() => run.check(), e => e.kind === "yield"); });
  run.take(); await run.during("escape", async () => { run.signal("danger"); run.check(); run.signal("stop"); assert.throws(() => run.check()); });
  run.take(); assert.throws(() => run.check(), e => e.kind === "stop");
});

test("the ghost check goes off for 10, then 20 minutes after six silent breaks, and comes back", async () => {
  const { EventEmitter } = require("node:events"); const { Vec3 } = require("vec3");
  let clock = 0, gone = false; const says = [];
  // The library clears the block by itself after a dig; this server never says anything.
  const block = { name: "stone", position: new Vec3(0, 0, 0), hardness: 1.5, stateId: 1 };
  const bot = { _client: new EventEmitter(), entity: { position: new Vec3(0, 0, 0), onGround: true }, digTime: () => 1, dig: async () => { gone = true; }, world: { setBlockStateId() { gone = false; } } };
  const terrain = { at: () => gone ? { name: "air" } : block, isWater: () => false, bringsDown: () => false, mayBreak: () => true };
  const stats = { mined: 0, ghosts: 0 };
  const d = createDigger({ bot, run: createRun(), cfg: { noGhostBlocks: true }, speed: { delay: () => 5 }, tools: { forBlock: () => ({ ok: true, any: true }) }, handling: {}, terrain, stats, say: t => says.push(t), now: () => clock });
  // Silent for long: the check waits 1.5 s at least, so make its timer quick for this test.
  const real = global.setTimeout; global.setTimeout = (f, ms, ...a) => real(f, Math.min(ms, 5), ...a);
  try {
    for (let i = 0; i < 6; i++) await d.breakAt(new Vec3(0, 0, 0));
    assert.equal(stats.ghosts, 6); assert.match(says[0], /10 minutes/);
    await d.breakAt(new Vec3(0, 0, 0)); assert.equal(stats.ghosts, 6); assert.equal(stats.mined, 1); gone = false;
    clock = 11 * 60000; for (let i = 0; i < 6; i++) await d.breakAt(new Vec3(0, 0, 0)); assert.match(says[1], /20 minutes/);
  } finally { global.setTimeout = real; }
});
test("the digger waits with its tool while the bot takes a bite, but not when it is buried or out of air", async () => {
  const { Vec3 } = require("vec3");
  const held = []; let eats = true; const bot = { entity: { position: new Vec3(0, 0, 2), onGround: true }, oxygenLevel: 20, digTime: () => 10, dig: async () => {} };
  const terrain = { at: () => ({ name: "stone" }), mayBreak: () => true, bringsDown: () => false, fallFrom: () => 0 };
  const d = createDigger({ bot, run: createRun(), cfg: {}, speed: { delay: () => 5 }, tools: { forBlock: () => ({ ok: true, item: { name: "iron_pickaxe" } }) }, handling: { hold: async i => { held.push([i.name, eats]); return true; } }, terrain, eating: () => eats, stats: { mined: 0, ghosts: 0 }, say() {} });
  const at = new Vec3(0, 0, 0); setTimeout(() => { eats = false; }, 250); assert.equal(await d.breakAt(at), "mined"); assert.deepEqual(held, [["iron_pickaxe", false]]);
  eats = true; await d.breakAt(at, { anyway: true }); assert.deepEqual(held[1], ["iron_pickaxe", true]); bot.oxygenLevel = 8; await d.breakAt(at); assert.equal(held.length, 3);
  bot.oxygenLevel = 20; const t = Date.now(); await d.breakAt(at); assert.ok(Date.now() - t > 2500 && Date.now() - t < 6000, "never for ever");
});

test("a poor place: one block of rock now and then doesn't make up for all the tries that lead nowhere, an ore does", () => {
  const { createPlace } = require("../src/place"); let t = 0;
  // Tries of a minute that end nowhere, and one block after every second of them: seven in a quarter of an hour.
  const stay = (rock, every = 2) => { const p = createPlace({ plentiful: () => rock, band: () => !rock, now: () => t }), from = t; p.arrived(); for (let k = 1; k <= 60; k++) { t += 60000; p.trouble(60000); if (p.poor()) break; if (k % every === 0) p.mined(); } return (t - from) / 60000; };
  assert.ok(stay(true) <= 3, "rock"); assert.equal(stay(false), 60, "an ore now and then is what it came for"); assert.ok(stay(false, 99) <= 12, "nothing at all");
  const p = createPlace({ plentiful: () => true, now: () => t }); p.arrived(); for (let k = 0; k < 300; k++) { t += 2000; p.mined(); if (k % 9 === 0) p.trouble(3000); assert.ok(!p.poor(), "a good place with a hitch now and then"); }
  const q = createPlace({ now: () => t }); q.arrived(); for (let k = 0; k < 4; k++) q.trouble(); assert.ok(!q.poor(), "not in the first minute"); t += 61000; assert.ok(q.poor()); q.left(); q.arrived(); for (let k = 0; k < 4; k++) q.trouble(); t += 61000; assert.ok(!q.poor(), "more patient with the next one"); t += 30000; assert.ok(q.poor());
});
