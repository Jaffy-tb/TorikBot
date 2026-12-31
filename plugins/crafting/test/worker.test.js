// A whole order with a fake bot, fake chests and a fake storage API.
const test = require("node:test");
const assert = require("node:assert");
const { setup } = require("./world");

test("an order: storage delivers, the bot crafts, everything ends in the dumpchest, gear stays", async () => {
  const s = setup({ stock: { oak_log: 10 }, inv: { 36: ["diamond_pickaxe", 1], 37: ["bread", 10], 9: ["cobblestone", 5] } });
  const o = s.store.add("chest", 3);
  await s.worker.tick();
  assert.strictEqual(s.store.order(o.id).status, "done", s.store.order(o.id).message);
  assert.strictEqual(s.store.order(o.id).made, 3);
  assert.deepStrictEqual(s.delivered, [["oak_log", 6]]);
  assert.strictEqual(s.stock.oak_log, 4);
  assert.strictEqual(s.count(s.dump, "chest"), 3);
  assert.strictEqual(s.count(s.dump, "cobblestone"), 5, "junk it carried went to the dumpchest first");
  assert.strictEqual(s.count(s.supply, "oak_log"), 0);
  assert.strictEqual(s.count(s.bot.inventory.slots, "diamond_pickaxe"), 1);
  assert.strictEqual(s.count(s.bot.inventory.slots, "bread"), 10);
  assert.strictEqual(s.bot.inventory.slots.filter(Boolean).length, 2);
});

test("a crafted tool is dumped, not kept as gear", async () => {
  const s = setup({ stock: { iron_ingot: 9, stick: 10 }, inv: { 37: ["bread", 4] } });
  const o = s.store.add("iron_pickaxe", 2);
  await s.worker.tick();
  assert.strictEqual(s.store.order(o.id).status, "done", s.store.order(o.id).message);
  assert.strictEqual(s.count(s.dump, "iron_pickaxe"), 2);
  assert.strictEqual(s.count(s.bot.inventory.slots, "iron_pickaxe"), 0);
});

test("a big order runs in rounds that fit the inventory", async () => {
  const s = setup({ stock: { oak_planks: 3000 }, inv: {} });
  const o = s.store.add("chest", 300);   // 2400 planks: far more than one inventory
  await s.worker.tick();
  assert.strictEqual(s.store.order(o.id).status, "done", s.store.order(o.id).message);
  assert.strictEqual(s.count(s.dump, "chest") , 300);
  assert.ok(s.delivered.length > 1);
  assert.strictEqual(s.stock.oak_planks, 600);
});

test("missing ingredients: stops with a clear message and takes nothing", async () => {
  const s = setup({ stock: { oak_planks: 4 } });
  const o = s.store.add("chest", 1);
  await s.worker.tick();
  assert.strictEqual(s.store.order(o.id).status, "failed");
  assert.match(s.store.order(o.id).message, /missing .*Planks/);
  assert.deepStrictEqual(s.delivered, []);
});

test("server ignores clicks: order still completes", async () => {
  const s = setup({ stock: { oak_log: 20, cobblestone: 64 }, ignore: 0.2 });
  const o = s.store.add("furnace", 2);
  await s.worker.tick();
  assert.strictEqual(s.store.order(o.id).status, "done", s.store.order(o.id).message);
  assert.strictEqual(s.count(s.dump, "furnace"), 2, JSON.stringify(s.store.order(o.id)) + s.notes.join("|"));
});

test("whole network: the crafting bot takes exact amounts from storage chests and reports each chest", async () => {
  const s = setup({ source: "network", inv: { 37: ["bread", 5] }, chests: [{ items: [["oak_log", 3], ["cobblestone", 64]] }, { items: [["oak_log", 64]] }] });
  const o = s.store.add("chest", 3);   // 6 logs
  await s.worker.tick();
  assert.strictEqual(s.store.order(o.id).status, "done", s.store.order(o.id).message);
  assert.strictEqual(s.count(s.dump, "chest"), 3);
  assert.deepStrictEqual(s.delivered, [], "no storage-bot deliveries");
  // 6 logs left storage in total, and the index says so right away.
  assert.strictEqual(s.count(s.net[0].slots, "oak_log") + s.count(s.net[1].slots, "oak_log"), 61);
  assert.strictEqual(s.indexed("oak_log"), 61);
  assert.strictEqual(s.indexed("cobblestone"), 64);
  assert.ok(s.reports.length >= 1);
  assert.strictEqual(s.count(s.dump, "oak_log") + s.count(s.dump, "oak_planks"), 0, "took exactly what it needed");
});

test("whole network: a stale index is corrected and the order stops cleanly", async () => {
  const s = setup({ source: "network", chests: [{ items: [["oak_log", 1]], indexed: [["oak_log", 10]] }] });
  const o = s.store.add("chest", 2);   // needs 4 logs; the chest really has 1
  await s.worker.tick();
  assert.strictEqual(s.store.order(o.id).status, "failed");
  assert.match(s.store.order(o.id).message, /less than the storage index said/);
  assert.strictEqual(s.indexed("oak_log"), 0, "index matches the chest now");
  assert.strictEqual(s.count(s.dump, "oak_log"), 1, "what it took went to the dumpchest");
});

test("whole network with ignored clicks", async () => {
  const s = setup({ source: "network", ignore: 0.2, chests: [{ items: [["oak_log", 7], ["iron_ingot", 20]] }] });
  const o = s.store.add("iron_pickaxe", 2);
  await s.worker.tick();
  assert.strictEqual(s.store.order(o.id).status, "done", s.store.order(o.id).message);
  assert.strictEqual(s.count(s.dump, "iron_pickaxe"), 2);
  assert.strictEqual(s.indexed("iron_ingot"), s.count(s.net[0].slots, "iron_ingot"));
  assert.strictEqual(s.indexed("oak_log"), s.count(s.net[0].slots, "oak_log"));
});

test("whole network, big order with several ingredients: exact amounts per round, never fills up with one", async () => {
  const many = (n, k) => Array(k).fill([n, 64]);
  const s = setup({ source: "network", inv: { 37: ["bread", 5] }, chests: [
    { items: [...many("cobblestone", 20)] }, { items: [...many("stripped_oak_log", 5), ...many("iron_ingot", 3), ...many("redstone", 3)] }] });
  const o = s.store.add("piston", 150);   // 150 iron, 150 redstone, 600 cobble, 450 planks (113 logs)
  await s.worker.tick();
  assert.strictEqual(s.store.order(o.id).status, "done", s.store.order(o.id).message);
  assert.strictEqual(s.count(s.dump, "piston"), 150);
  assert.strictEqual(s.count(s.dump, "cobblestone") + s.count(s.dump, "iron_ingot") + s.count(s.dump, "redstone"), 0, "took exactly what each round needed");
  assert.ok(s.count(s.dump, "oak_planks") < 4, "only the planks rounding leftover");
  assert.strictEqual(s.indexed("cobblestone"), 20 * 64 - 600);
  assert.strictEqual(s.indexed("iron_ingot"), 192 - 150);
});

// Controller plugin: a missing ingredient is asked for, the order waits (the bot isn't taken
// from its other job), then runs once the items are in storage, inside a controller lease.
test("controller: missing cobblestone is requested, the order waits, then crafts with a lease", async () => {
  const s = setup({ stock: { oak_log: 4 } });
  const calls = [], reqs = new Map();
  globalThis.TorikBotShared.controller = { version: 1,
    supply: ({ items, chain }) => { calls.push(["supply", items.map(([n, c]) => `${c} ${n}`).join(","), chain.join(">")]); const r = { id: 7, kind: "gather", item: items[0][0], count: items[0][1] }; reqs.set(7, { ...r, status: "running", got: 0 }); return { requests: [r], refused: [] }; },
    status: ids => ids.map(id => reqs.get(id)),
    acquire: async (id, owner) => { calls.push(["acquire", owner]); return { release: () => calls.push(["release"]) }; }
  };
  const o = s.store.add("furnace", 1);
  await s.worker.tick();
  assert.strictEqual(s.store.order(o.id).status, "waiting", s.store.order(o.id).message);
  assert.deepStrictEqual(calls, [["supply", "8 cobblestone", "craft:furnace"]]);
  assert.deepStrictEqual(s.delivered, []);
  await s.worker.tick();
  assert.match(s.store.order(o.id).message, /Waiting for Cobblestone 0\/8/);
  // The gathering bot is done and the storage bot sorted the cobblestone in.
  reqs.get(7).status = "done"; s.stock.cobblestone = 8;
  await s.worker.tick();
  assert.strictEqual(s.store.order(o.id).status, "done", s.store.order(o.id).message);
  assert.deepStrictEqual(calls.slice(1), [["acquire", "crafting"], ["release"]]);
  assert.strictEqual(s.count(s.dump, "furnace"), 1);
});

// The owner (1.5.1): an order planned with old recipes kept waiting for popped chorus fruit after
// core rc.52 dropped them. Requests for items today's plan doesn't need are cancelled.
test("controller: a request for something no longer needed is cancelled and the order plans again", async () => {
  const s = setup({ stock: { oak_log: 4 } });
  const reqs = new Map([[9, { id: 9, kind: "smelt", item: "popped_chorus_fruit", count: 4, status: "running", got: 0 }]]), cancelled = [];
  globalThis.TorikBotShared.controller = { version: 1,
    supply: ({ items }) => { const r = { id: 10, kind: "gather", item: items[0][0], count: items[0][1] }; reqs.set(10, { ...r, status: "running", got: 0 }); return { requests: [r], refused: [] }; },
    status: ids => ids.map(id => reqs.get(id)),
    cancel: id => { cancelled.push(id); reqs.get(id).status = "cancelled"; return true; },
    acquire: async () => ({ release() {} }) };
  const o = s.store.add("furnace", 1);
  s.store.update(o.id, { status: "waiting", wait: { requests: [9], rounds: 1 }, message: "Waiting for Popped Chorus Fruit 0/4" });
  await s.worker.tick();
  assert.deepStrictEqual(cancelled, [9]);
  await s.worker.tick();
  const now = s.store.order(o.id);
  assert.strictEqual(now.status, "waiting", now.message);
  assert.match(now.message, /Cobblestone/);
});

test("controller: a request that fails fails the order with the reason", async () => {
  const s = setup({ stock: {} });
  globalThis.TorikBotShared.controller = { version: 1,
    supply: ({ items }) => ({ requests: [], refused: items.map(([item, count]) => ({ item, count, reason: "nothing can gather or smelt it" })) }),
    status: () => [], acquire: async () => ({ release() {} }) };
  const o = s.store.add("chest", 1);
  await s.worker.tick();
  assert.strictEqual(s.store.order(o.id).status, "failed");
  assert.match(s.store.order(o.id).message, /nothing can gather or smelt it/);
});

// The owner (1.2.2): round 2 stopped with "unresolved transfer" because the storage bot was busy
// sorting round 1's results out of the dumpchest. A transfer in progress is waited out.
test("whole network: a storage transfer in progress mid-order is waited out, not an error", async () => {
  const s = setup({ source: "network", inv: { 37: ["bread", 5] }, chests: [{ items: [["oak_log", 64]] }] });
  let checks = 0;
  globalThis.TorikBotShared.storage.hasHold = () => { checks++; return checks >= 2 && checks <= 3; };   // busy when the pull starts
  const o = s.store.add("chest", 2);
  await s.worker.tick();
  assert.strictEqual(s.store.order(o.id).status, "done", s.store.order(o.id).message);
  assert.ok(checks >= 4);
  assert.strictEqual(s.count(s.dump, "chest"), 2);
});

test("controller: requests done but storage still short and nothing in the dumpchest: asks again at once (fresh)", async () => {
  const s = setup({ stock: { oak_log: 4 } });
  const asks = [], reqs = new Map(); let id = 7;
  globalThis.TorikBotShared.storage.totals = n => s.stock[n] || 0;   // nothing waiting in Drop-Off
  globalThis.TorikBotShared.controller = { version: 1,
    supply: ({ items, fresh }) => { asks.push([items.map(([n, c]) => `${c} ${n}`).join(","), !!fresh]); const r = { id: id++, kind: "gather", item: items[0][0], count: items[0][1] }; reqs.set(r.id, { ...r, status: "running", got: 0 }); return { requests: [r], refused: [] }; },
    status: ids => ids.map(i => reqs.get(i)),
    acquire: async () => ({ release() {} }) };
  const o = s.store.add("furnace", 1);
  await s.worker.tick();
  reqs.get(7).status = "done";   // delivered, but storage still has no cobblestone
  await s.worker.tick();
  assert.deepStrictEqual(asks, [["8 cobblestone", false], ["8 cobblestone", true]]);
  assert.strictEqual(s.store.order(o.id).status, "waiting");
});

test("controller: an ingredient that runs out at the table asks for more instead of stopping", async () => {
  const s = setup({ source: "network", inv: { 37: ["bread", 5] }, chests: [{ items: [["oak_log", 64], ["cobblestone", 64], ["cobblestone", 64], ["iron_ingot", 64], ["redstone", 64]] }] });
  const asks = [];
  globalThis.TorikBotShared.controller = { version: 1,
    supply: ({ items, fresh }) => { asks.push([items.map(([n, c]) => `${c} ${n}`).join(","), !!fresh]); return { requests: [{ id: 3, kind: "gather", item: items[0][0], count: items[0][1] }], refused: [] }; },
    status: () => [{ id: 3, status: "running", got: 0, count: 1, item: "cobblestone" }], acquire: async () => ({ release() {} }) };
  // Cobblestone vanishes from the bot just before crafting (as if it died or dropped it).
  const real = require("../src/clicks").craftStep;
  const clicksMod = require("../src/clicks");
  clicksMod.craftStep = async (bot, ...rest) => {
    for (let i = 9; i <= 44; i++) if (bot.inventory.slots[i]?.name === "cobblestone") bot.inventory.slots[i] = null;
    for (const c of s.net) c.slots = c.slots.map(x => x?.name === "cobblestone" ? null : x), c.index = c.index.filter(([n]) => n !== "cobblestone");
    return real(bot, ...rest);
  };
  try {
    const o = s.store.add("piston", 10);
    await s.worker.tick();
    assert.strictEqual(s.store.order(o.id).status, "waiting", s.store.order(o.id).message);
    assert.deepStrictEqual(asks.at(-1), ["40 cobblestone", true]);
  } finally { clicksMod.craftStep = real; }
});

test("rule: craft all diamonds into blocks but keep 640 (chain of orders, never dips into the 640)", async () => {
  const many = (n, k) => Array(k).fill([n, 64]);
  const rule = { id: "r1", type: "all", output: "diamond_block", keep: 640, enabled: true };
  const s = setup({ source: "network", inv: { 37: ["bread", 5] }, rules: [rule], chests: [{ items: [...many("diamond", 20), ["diamond", 40]] }] });   // 1320 diamonds
  for (let i = 0; i < 4; i++) { s.worker.checkRulesNow(); await s.worker.tick(); await s.worker.tick(); }
  // (1320 - 640) / 9 = 75 blocks, 5 diamonds left over above the kept 640.
  assert.strictEqual(s.count(s.dump, "diamond_block"), 75);
  assert.strictEqual(s.indexed("diamond"), 645);
  assert.match(s.worker.ruleNotes().r1, /Nothing to craft.*keeping 640 Diamond/);
});

test("rule: keep N in stock crafts only the shortfall", async () => {
  const rule = { id: "k1", type: "keep", output: "chest", target: 5, enabled: true };
  const s = setup({ source: "network", rules: [rule], chests: [{ items: [["oak_planks", 64]] }] });
  s.worker.checkRulesNow(); await s.worker.tick(); await s.worker.tick();
  assert.strictEqual(s.count(s.dump, "chest"), 5);
  assert.strictEqual(s.indexed("oak_planks"), 24);
});
