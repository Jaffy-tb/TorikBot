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
  assert.equal(catalog.canGather(registry, "cobblestone"), true); assert.equal(catalog.canGather(registry, "diamond_sword"), false);
});

const bag = list => { const slots = Array(46).fill(null); for (const [slot, name, count, more] of list) slots[slot] = { slot, name, count, stackSize: 64, type: registry.itemsByName[name].id, ...more }; return { registry, inventory: { slots } }; };
const rules = (cfg, wanted, more = {}) => ({ cfg: complete(cfg), wanted: new Set(wanted), secured: new Set(), ...more });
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
  const terrain = { at: () => gone ? { name: "air" } : block, isWater: () => false, mayBreak: () => true };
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
