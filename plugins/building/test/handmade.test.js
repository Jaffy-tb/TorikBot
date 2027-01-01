const test = require("node:test"), assert = require("node:assert");
const reg = require("prismarine-registry")("26.1"), { Vec3 } = require("vec3");
const { createWorld } = require("./support/world"), { addBenches } = require("./support/benches"), hand = require("../src/handmade");
const list = o => Object.entries(o).map(([item, count]) => ({ item, count })), sum = l => Object.fromEntries(l.map(x => [x.item, x.count]));

test("works out the raw things for a build, with table, furnaces, fuel and spare pickaxes", () => {
  const l = hand.raw(reg, list({ cobbled_deepslate: 1000, hopper: 9, iron_door: 1, stone_button: 2, oak_trapdoor: 8, torch: 11 })), r = sum(l);
  assert.ok(l.every(x => hand.isRaw(x.item) && !x.cannot), JSON.stringify(l));
  assert.equal(r.raw_iron, 51); assert.ok(r.oak_log >= 24 && r.oak_log < 40); assert.ok(r.coal >= 10); assert.ok(r.cobbled_deepslate >= 1000); assert.equal(r.bamboo, undefined);
  assert.deepEqual(hand.raw(reg, list({ hopper: 2 }), new Map([["hopper", 2]])), []);
  assert.equal(sum(hand.raw(reg, list({ chest: 1 }), new Map([["spruce_log", 10]]))).oak_log, undefined, "any wood does for a chest");
  assert.deepEqual(hand.raw(reg, list({ glowstone: 3 })), [{ item: "glowstone", count: 3, cannot: true }]);
});

test("makes tools, hoppers and a door from raw things and takes table and furnaces along", { timeout: 240000 }, async () => {
  const world = await createWorld({ ground: 64, size: 2 }), log = addBenches(world, null, { ms: 30 }); hand._test.fast?.(30);
  try {
    const bot = await world.join("maker", new Vec3(8.5, 65, 8.5)); await new Promise(r => setTimeout(r, 500));
    const has = n => bot.inventory.items().reduce((a, i) => a + (i.name === n ? i.count : 0), 0), warned = [], o = { log: (l, t) => l === "warn" && warned.push(t) };
    assert.equal(hand.tools(bot).item, "wooden_pickaxe"); assert.deepEqual(hand.tools(bot).raw, [{ item: "oak_log", count: 3 }]);
    world.give("maker", "oak_log", 30); await new Promise(r => setTimeout(r, 200));
    assert.equal(await hand.make(bot, "wooden_pickaxe", 1, o), 1); assert.equal(has("crafting_table"), 1);
    assert.equal(hand.tools(bot).item, "stone_pickaxe"); world.give("maker", "cobblestone", 60); await new Promise(r => setTimeout(r, 200));
    assert.equal(await hand.make(bot, "stone_pickaxe", 1, o), 1); assert.equal(hand.tools(bot).item, "iron_pickaxe");
    await assert.rejects(hand.make(bot, "hopper", 2, o), e => e.lacking?.some(x => x.item === "raw_iron" && x.count === 10));
    world.give("maker", "raw_iron", 30); world.give("maker", "coal", 12); await new Promise(r => setTimeout(r, 200));
    assert.equal(await hand.make(bot, "hopper", 2, o), 2); assert.equal(await hand.make(bot, "iron_door", 1, o), 3); assert.equal(await hand.make(bot, "stone_button", 2, o), 2);
    assert.equal(has("crafting_table"), 1); assert.ok(has("furnace") >= 1); assert.equal(has("raw_iron"), 14); assert.equal(log.left, 0, "nothing stays in a furnace"); assert.deepEqual(warned, []);
    assert.ok(![...Array(17 * 17)].some((_, i) => /table|furnace/.test(world.at(i % 17, 65, Math.floor(i / 17)).name)), "nothing stays behind");
    // Cancelled halfway: everything comes along again.
    const t0 = Date.now(); await assert.rejects(hand.make(bot, "bucket", 1, { ...o, check: () => { if (log.opened.at(-1) === "furnace" && Date.now() - t0 > 900) throw new Error("cancelled"); } }), /cancelled/);
    assert.ok(has("raw_iron") + has("iron_ingot") >= 14); assert.equal(has("crafting_table"), 1);
  } finally { world.close(); }
});

// a bot failed over and over with "the table doesn't show Oak Planks as the
// result (it shows nothing; grid 1:1 oak_log)" until it could open some other window.
for (const [name, stuck] of [["the server still has another window open", "window"], ["the server works nothing out", "blank"]])
  test(`makes planks in its own grid although ${name}`, { timeout: 120000 }, async () => {
    const world = await createWorld({ ground: 64, size: 2 }); addBenches(world, null, { ms: 30 }); hand._test.fast?.(30);
    try {
      const bot = await world.join("maker", new Vec3(8.5, 65, 8.5)); await new Promise(r => setTimeout(r, 500));
      const p = [...world.players.values()].find(x => x.name === "maker"), said = [];
      world.give("maker", "oak_log", 3); await new Promise(r => setTimeout(r, 200));
      if (stuck === "window") p.open = { w: require("prismarine-windows")(world.registry).createWindow(9, "minecraft:crafting", "crafting"), kind: "crafting" };
      else {   // Everything is answered, only the result stays away until the inventory was closed.
        let dead = true; const write = p.c.write.bind(p.c), close = world.hooks.close;
        p.c.write = (n, d) => write(n, dead && n === "window_items" && d.windowId === 0 ? { ...d, items: d.items.map((it, i) => i ? it : require("prismarine-item")(world.registry).toNotch(null)) } : d);
        world.hooks.close = q => { dead = false; close(q); };
      }
      assert.equal(await hand.make(bot, "crafting_table", 1, { log: (l, t) => said.push(t) }), 1);
      const count = n => bot.inventory.items().reduce((a, i) => a + (i.name === n ? i.count : 0), 0);
      assert.equal(count("crafting_table"), 1); assert.equal(count("oak_log"), 2, "nothing got lost"); if (process.env.VERBOSE) console.log(said);
    } finally { world.close(); }
  });

// The same line, from planks that lay in the grid while the bag was full.
for (const [name, logs, slabs] of [["and the log's slot is the only one that comes free", 1, 35], ["and nothing comes free", 20, 35]])
  test(`makes planks with a full bag and old planks in its own grid, ${name}`, { timeout: 120000 }, async () => {
    const world = await createWorld({ ground: 64, size: 2 }); addBenches(world, null, { ms: 30 }); hand._test.fast?.(30);
    try {
      const bot = await world.join("maker", new Vec3(8.5, 65, 8.5)), clicks = require("../../../core/src/shared/clicks"); await new Promise(r => setTimeout(r, 500));
      const p = [...world.players.values()].find(x => x.name === "maker"), Item = require("prismarine-item")(world.registry), id = n => world.registry.itemsByName[n].id, said = [];
      for (let i = 0; i < slabs; i++) world.give("maker", "cobblestone_slab", 64); world.give("maker", "oak_log", logs);
      p.own = p.own || require("prismarine-windows")(world.registry).createWindow(0, "minecraft:inventory", "Inventory"); p.own.slots[3] = new Item(id("oak_planks"), 2); await new Promise(r => setTimeout(r, 200));
      const go = () => clicks.craftStep(bot, bot.inventory, { cells: [{ slot: 1, names: ["oak_log"] }], count: 4, result: "oak_planks" }, 1, { gridSlots: [1, 2, 3, 4], delayMs: 30, say: t => said.push(t) });
      const count = n => bot.inventory.items().reduce((a, i) => a + (i.name === n ? i.count : 0), 0);
      if (logs === 1) { assert.equal(await go(), 1); assert.equal(count("oak_planks"), 6); }
      else {   // Really no room: says so, and works again as soon as one stack is gone.
        await assert.rejects(go(), /is the inventory full/); assert.ok(!p.own.slots[1] || !p.own.slots[3], "the grid isn't left blocked");
        world.take("maker", "cobblestone_slab", 64); await new Promise(r => setTimeout(r, 200)); assert.equal(await go(), 1); assert.ok(count("oak_planks") >= 4);
      }
      if (process.env.VERBOSE) console.log(said);
    } finally { world.close(); }
  });

test("what an earlier try left on the cursor and in the grid doesn't spoil the next one", { timeout: 60000 }, async () => {
  const world = await createWorld({ ground: 64, size: 2 }); addBenches(world, null, { ms: 30 }); hand._test.fast?.(30);
  try {
    const bot = await world.join("maker", new Vec3(8.5, 65, 8.5)); await new Promise(r => setTimeout(r, 500)); const count = n => bot.inventory.items().reduce((a, i) => a + (i.name === n ? i.count : 0), 0);
    world.give("maker", "oak_planks", 7); world.give("maker", "oak_log", 2); await new Promise(r => setTimeout(r, 200)); const at = n => bot.inventory.items().find(i => i.name === n).slot;
    await bot.clickWindow(at("oak_log"), 1, 0); await bot.clickWindow(2, 0, 0); await bot.clickWindow(at("oak_planks"), 0, 0); await new Promise(r => setTimeout(r, 300)); assert.equal(bot.inventory.selectedItem?.name, "oak_planks"); assert.ok(bot.inventory.slots[2]);
    await hand.tidy(bot); assert.equal(bot.inventory.selectedItem, null); assert.ok(![1, 2, 3, 4].some(s => bot.inventory.slots[s])); assert.equal(count("oak_planks"), 7); assert.equal(count("oak_log"), 2);
    assert.equal(await hand.make(bot, "crafting_table", 1), 1);
  } finally { world.close(); }
});

test("flint comes out of the same few blocks of gravel, and a fletching table and a loom count as something a crew can make", { timeout: 60000 }, async () => {
  const l = sum(hand.raw(reg, list({ fletching_table: 1, loom: 1 }))); assert.equal(l.flint, 2); assert.equal(l.string, 2);
  const world = await createWorld({ ground: 64, size: 2 }); addBenches(world, null, { ms: 30 }); let dug = 0;
  try {
    const bot = await world.join("maker", new Vec3(8.5, 65, 8.5)); await new Promise(r => setTimeout(r, 500)); const old = world.hooks.dug;
    world.hooks.dug = (p, name, at) => { if (name === "gravel") world.give("maker", ++dug % 4 ? "gravel" : "flint", 1); else old?.(p, name, at); };
    world.give("maker", "gravel", 4); await new Promise(r => setTimeout(r, 200)); const has = n => bot.inventory.items().reduce((a, i) => a + (i.name === n ? i.count : 0), 0);
    assert.equal(await hand.sift(bot, 2), 2); assert.equal(has("flint"), 2); assert.equal(has("gravel"), 2); assert.equal(dug, 8);
  } finally { world.close(); }
});

// Once the base has furnaces, sand is brought home and becomes glass there, not out in the wild.
test("at the base it works with the furnaces and the table that stand there, and sets nothing up", { timeout: 60000 }, async () => {
  assert.deepEqual(sum(hand.raw(reg, list({ glass: 64 }), new Map(), { home: true })), { sand: 64, coal: 9 }, "no logs and cobblestone for furnaces of its own");
  const world = await createWorld({ ground: 64, size: 2, build: ({ set }) => { for (const x of [4, 5, 6]) set(x, 65, 4, "furnace", { facing: "south", lit: "false" }); set(12, 65, 12, "crafting_table"); } }), log = addBenches(world, null, { ms: 30 }); hand._test.fast?.(30);
  try {
    const bot = await world.join("maker", new Vec3(8.5, 65, 12.5)), { goals } = require("mineflayer-pathfinder"); await new Promise(r => setTimeout(r, 500)); let walked = 0;
    const at = { tables: [[12, 65, 12]], furnaces: [[4, 65, 4], [5, 65, 4], [6, 65, 4]], walk: async (x, y, z) => { walked++; await bot.pathfinder.goto(new goals.GoalNear(x, y, z, 2)); } };
    world.give("maker", "sand", 40); world.give("maker", "coal", 10); await new Promise(r => setTimeout(r, 200)); const has = n => bot.inventory.items().reduce((a, i) => a + (i.name === n ? i.count : 0), 0);
    assert.equal(await hand.make(bot, "glass_pane", 32, { at }), 32); assert.equal(has("glass"), 0); assert.equal(has("sand"), 28); assert.ok(walked >= 2); assert.equal(log.left, 0, "nothing stays in a furnace");
    for (const x of [4, 5, 6]) assert.equal(world.at(x, 65, 4).name, "furnace"); assert.equal(world.at(12, 65, 12).name, "crafting_table"); assert.equal(has("furnace") + has("crafting_table"), 0);
  } finally { world.close(); }
});

test("a name tag, from paper and one iron ingot (the endermite over an Enderman grinder gets one)", { timeout: 60000 }, async () => {
  const world = await createWorld({ ground: 64, size: 2 }); addBenches(world, null, { ms: 30 }); hand._test.fast?.(30);
  try {
    const bot = await world.join("maker", new Vec3(8.5, 65, 8.5)); await new Promise(r => setTimeout(r, 500)); world.give("maker", "paper", 1); world.give("maker", "iron_ingot", 1); await new Promise(r => setTimeout(r, 200));
    await hand.make(bot, "iron_nugget", 1, { log: () => {} }); assert.equal(await hand.make(bot, "name_tag", 1, { log: () => {} }), 1, "from the nuggets it has, not from gold"); assert.ok(bot.inventory.items().some(i => i.name === "name_tag"));
  } finally { world.close(); }
});
