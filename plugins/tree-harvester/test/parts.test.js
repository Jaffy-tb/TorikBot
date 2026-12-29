// What counts as a tree, the settings, the axe, and the plugin's place among the other jobs.
const test = require("node:test"), assert = require("node:assert");
const { createForest, tree, v } = require("./support/world");
const { loadPlugin, lib } = require("./support/plugin");
globalThis.TorikBotLib = lib;
const settings = require("../src/settings"), T = require("../src/trees"), P = require("../src/pack");

test("only natural trees count", async t => {
  const w = await createForest({ build: ({ set, fill }) => {
    tree(set, 0, 0); tree(set, 12, 0, { wood: "spruce", height: 14 });
    tree(set, 0, 14); set(1, 65, 14, "oak_planks");                                   // a house beside it
    fill([14, 65, 14], [14, 69, 14], "oak_log");                                      // a pillar
    fill([20, 65, 20], [24, 67, 20], "birch_log");                                    // a cabin wall
    tree(set, -14, 0); set(-13, 66, 0, "lava");                                       // about to burn
    tree(set, -14, -14); set(-14, 64, -14, "stone_bricks");                           // stands on a floor
    tree(set, 14, -14);                                                               // leaves placed below
  } });
  t.after(() => w.close());
  for (let y = 65; y < 72; y++) for (let x = 12; x < 17; x++) for (let z = -16; z < -11; z++) if (w.get(x, y, z) === "oak_leaves") w.placed(x, y, z);
  await new Promise(r => setTimeout(r, 300));
  const r = await T.scan(w.bot, lib.finder.findBlocks, { radius: 48 });
  assert.deepEqual(r.trees.map(t => t.key).sort(), ["0,65,0", "12,65,0"], JSON.stringify(r.reasons));
  assert.equal(r.trees.find(t => t.name === "spruce_log").logs.length, 14);
  assert.equal(T.inspect(w.bot, v(0, 66, 0)).logs.length, 5);
});

test("settings are checked", () => {
  const ok = settings.validate({ wood: ["spruce", "oak"], junk: "minecraft:Stick, *_sapling", rtpCommand: "" });
  assert.deepEqual(ok.wood, ["oak", "spruce"]); assert.deepEqual(ok.junk, ["stick", "*_sapling"]); assert.equal(ok.rtpCommand, "");
  for (const bad of [{ wood: ["stone"] }, { junk: "*" }, { rtpCommand: "rtp" }, { returnCommand: "/tp 12 12 12" }, { radius: 400 }, { output: "burn" }, { output: "sell", sellCommand: "" }, { axeOnly: true }])
    assert.throws(() => settings.validate(bad), e => e.status === 400, JSON.stringify(bad));
});

test("picks the best axe, or the one that was asked for", () => {
  const Item = require("prismarine-item")(require("prismarine-registry")("1.21.4")), reg = require("prismarine-registry")("1.21.4");
  const bot = { registry: reg, inventory: { slots: Array(46).fill(null) } }, put = (s, n, c = 1) => { const i = new Item(reg.itemsByName[n].id, c); i.slot = s; return bot.inventory.slots[s] = i; };
  const c = settings.DEFAULTS;
  assert.equal(P.chooseAxe(bot, c), null);
  put(10, "stone_axe"); put(11, "iron_axe"); put(12, "iron_pickaxe");
  assert.equal(P.chooseAxe(bot, c).item.name, "iron_axe");
  const special = put(13, "wooden_axe"); special.components = [{ type: "custom_data", data: { id: "forest_feller" } }];
  assert.equal(P.chooseAxe(bot, { ...c, axeName: "Forest Feller" }).item, special);
  assert.equal(P.chooseAxe(bot, { ...c, axeName: "Forest Feller" }).named, true);
  assert.equal(P.chooseAxe(bot, { ...c, axeName: "something else", axeOnly: true }), null);
  put(14, "oak_sapling", 5); put(15, "oak_log", 5); put(16, "dirt", 64); put(17, "dirt", 64); put(18, "dirt", 64);
  assert.deepEqual(P.junk(bot, c).map(i => i.slot), [14, 18]);
});

test("one job per bot, both ways round", async t => {
  const p = loadPlugin({ bots: [{ id: 1, name: "Tester" }, { id: 2, name: "Keeper", storageBot: true }], shared: { jobs: { other: { label: "Other", has: () => busy } } } }); let busy = true;
  t.after(() => p.close());
  assert.equal((await p.call("POST", "/tree-harvester/1/start")).status, 409);
  assert.equal((await p.call("POST", "/tree-harvester/2/start")).status, 409);
  assert.equal((await p.call("POST", "/tree-harvester/9/start")).status, 404);
  busy = false;
  assert.equal((await p.call("POST", "/tree-harvester/1/start")).status, 200);
  assert.equal(p.shared.jobs["tree-harvester"].has(1), true); assert.equal(p.roles[0]({ id: 1 }), "tree-harvester"); assert.ok(p.ctx.veto(2, 1));
  assert.equal((await p.call("POST", "/tree-harvester/1/home")).status, 409);   // not in the game
  await p.call("POST", "/tree-harvester/1/stop"); assert.equal(p.shared.jobs["tree-harvester"].has(1), false);
});

test("work that ends badly after the bot was stopped leaves no stray error", async t => {
  const { createRun } = require("../src/util"), stray = [], on = e => stray.push(e.message);
  process.on("unhandledRejection", on); t.after(() => process.removeListener("unhandledRejection", on));
  const run = createRun(() => null); run.stop();
  await assert.rejects(run.race(Promise.reject(new Error("The goal was changed"))), { kind: "stop" });
  await new Promise(done => setTimeout(done, 20)); assert.deepEqual(stray, []);
});
