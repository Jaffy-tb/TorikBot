// Smelting plugin: planner (rules, furnace choice, fuel, inventory room), settings
// store, and one full run against a fake storage API, bot and furnaces.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const recipes = require("../src/recipes");
const { plan } = require("../src/planner");

const cfg = { perFurnace: 64, fuels: ["coal", "charcoal"], collectMinutes: 10, maxFurnaces: 12 };
const F = (id, kind = "furnace", state = null) => ({ id, kind, enabled: true, x: id, y: 64, z: 0, state });
const stockFrom = m => n => m[n] || 0;

test("recipes know common smelts and fuels", () => {
  assert.equal(recipes.byInput("raw_iron").output, "iron_ingot");
  assert.deepEqual(recipes.byOutput("glass").map(r => r.input).sort(), ["red_sand", "sand"]);
  assert.ok(recipes.byInput("beef").kinds.includes("smoker"));
  assert.ok(!recipes.byInput("sand").kinds.includes("blast_furnace"));
  assert.equal(recipes.perFuel("coal"), 8); assert.equal(recipes.perFuel("coal_block"), 80);
});

test("always-smelt uses all stock, spreads over furnaces, prefers blast furnaces for ore, and plans fuel", () => {
  const p = plan({ rules: [{ id: "a", type: "all", input: "raw_iron", output: "iron_ingot", enabled: true }],
    furnaces: [F(1), F(2, "blast_furnace"), F(3, "smoker")], config: cfg,
    stockOf: stockFrom({ raw_iron: 100, coal: 50 }), totalOf: () => 0 });
  // Spread in whole coal units: ceil(100/8) = 13 units over 2 furnaces -> 7 units (56) first.
  assert.equal(p.loads[2].count, 56, "blast furnace first");
  assert.equal(p.loads[1].count, 44);
  assert.equal(p.loads[3], undefined, "smokers can't smelt ore");
  assert.equal(p.take.raw_iron, 100);
  assert.equal(p.fuel.coal, 7 + 6, "56/8 + ceil(44/8)");
  assert.equal(p.needs.a.need, 100);
});

test("keep-stock counts the system and the furnaces; orders go first", () => {
  const furnaces = [F(1, "furnace", { input: { name: "sand", count: 20 }, fuel: { name: "coal", count: 3 }, output: { name: "glass", count: 10 }, eta: Date.now() + 99999, visitedAt: Date.now() }), F(2)];
  const rules = [
    { id: "k", type: "keep", output: "glass", input: "*", target: 1000, enabled: true },
    { id: "o", type: "order", output: "stone", input: "*", amount: 100, loaded: 40, enabled: true, createdAt: "2026-01-01" }
  ];
  const p = plan({ rules, furnaces, config: cfg, stockOf: stockFrom({ sand: 2000, cobblestone: 500, coal: 100 }), totalOf: n => n === "glass" ? 900 : 0 });
  assert.equal(p.needs.k.need, 1000 - 900 - 30, "20 cooking + 10 waiting in the output slot");
  assert.equal(p.needs.o.need, 60);
  assert.equal(p.loads[2].input, "cobblestone", "the free furnace goes to the order");
  assert.equal(p.loads[2].count, 60);
  assert.equal(p.loads[1].input, "sand", "furnace 1 already holds sand: top it up");
  assert.equal(p.loads[1].count, 44);
  assert.equal(p.fuel.coal, Math.ceil(60 / 8) + Math.ceil((64 - 24) / 8));
});

test("no fuel, no furnace kind and inventory room are reported", () => {
  const r = [{ id: "a", type: "all", input: "sand", output: "glass", enabled: true }];
  let p = plan({ rules: r, furnaces: [F(1)], config: cfg, stockOf: stockFrom({ sand: 64 }), totalOf: () => 0 });
  assert.equal(p.needs.a.note, "no fuel in storage"); assert.equal(Object.keys(p.loads).length, 0);
  p = plan({ rules: r, furnaces: [F(1, "smoker")], config: cfg, stockOf: stockFrom({ sand: 64, coal: 9 }), totalOf: () => 0 });
  assert.match(p.needs.a.note, /no furnace/);
  p = plan({ rules: r, furnaces: [F(1), F(2), F(3)], config: cfg, stockOf: stockFrom({ sand: 640, coal: 900 }), totalOf: () => 0, freeSlots: 3 });
  assert.equal(p.take.sand, 64 * 2, "2 sand stacks + 1 coal stack fit in 3 slots");
  assert.match(p.needs.a.note, /inventory full/);
});

test("finished furnaces are collected, running ones left alone, fuel topped up", () => {
  const now = Date.now();
  const p = plan({ rules: [], config: cfg, now, stockOf: stockFrom({ coal: 64 }), totalOf: () => 0, furnaces: [
    F(1, "furnace", { input: null, fuel: null, output: { name: "glass", count: 64 }, eta: now - 1, visitedAt: now - 1000 }),
    F(2, "furnace", { input: { name: "sand", count: 30 }, fuel: { name: "coal", count: 4 }, output: { name: "glass", count: 5 }, eta: now + 60000, visitedAt: now - 1000 }),
    F(3, "furnace", { input: { name: "sand", count: 30 }, fuel: null, output: null, eta: now + 60000, visitedAt: now - 1000 })] });
  assert.deepEqual(p.visit.map(v => [v.id, v.why]), [[1, "collect"], [3, "fuel"]]);
  assert.equal(p.fuel.coal, 4);
});

test("settings store validates rules", () => {
  const { DatabaseSync } = require("node:sqlite"); const d = new DatabaseSync(":memory:");
  d.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)");
  const store = require("../src/store").create({ prepare: s => d.prepare(s) });
  assert.throws(() => store.addRule({ type: "all", input: "dirt" }), /Don't know how to smelt/);
  const a = store.addRule({ type: "all", input: "minecraft:raw_iron" });
  assert.equal(a.output, "iron_ingot");
  assert.throws(() => store.addRule({ type: "all", input: "raw_iron" }), /already/);
  const k = store.addRule({ type: "keep", output: "glass", target: 1000 });
  assert.equal(k.input, "*");
  assert.throws(() => store.addRule({ type: "order", output: "stone", input: "sand", amount: 5 }), /doesn't smelt into/);
  const o = store.addRule({ type: "order", output: "stone", amount: 100 });
  assert.equal(o.status, "waiting");
  store.updateRule(k.id, { target: 500 }); assert.equal(store.rules().find(r => r.id === k.id).target, 500);
  assert.equal(store.addFurnace({ x: 1, y: 2, z: 3, kind: "smoker" }).added, true);
  assert.equal(store.addFurnace({ x: 1, y: 2, z: 3 }).added, false);
  store.setConfig({ fuels: ["coal_block", "bogus"], perFurnace: 500, customRecipes: [{ input: "raw_tin", output: "tin_ingot", kinds: ["furnace", "blast_furnace"] }] });
  assert.deepEqual(store.config().fuels, ["coal_block"]); assert.equal(store.config().perFurnace, 64);
  assert.equal(recipes.byInput("raw_tin").output, "tin_ingot");
  store.setConfig({ customRecipes: [] });
  d.close();
});

// ---- One full run with fakes ----
function fakeWorld() {
  let fpn = 0;
  const item = (name, count) => ({ name, count, type: name.length, fp: name });
  const bot = { entity: { position: { x: 0, y: 64, z: 0 } }, registry: { itemsByName: new Proxy({}, { get: () => ({ stackSize: 64 }) }) }, inventory: { slots: new Array(46).fill(null), selectedItem: null }, currentWindow: null };
  bot.inventory.slots[36] = item("bread", 10);   // its hand food
  const addInv = (name, n) => { for (let s = 9; s < 45 && n > 0; s++) { const i = bot.inventory.slots[s]; if (i && i.name === name && i.count < 64) { const m = Math.min(64 - i.count, n); i.count += m; n -= m; } } for (let s = 9; s < 45 && n > 0; s++) if (!bot.inventory.slots[s]) { const m = Math.min(64, n); bot.inventory.slots[s] = item(name, m); n -= m; } };
  const invCount = name => bot.inventory.slots.reduce((a, i, s) => a + (s >= 9 && i?.name === name ? i.count : 0), 0);
  const storage = { sand: 200, coal: 64, cobblestone: 30 };
  const furnaces = { 1: [null, null, item("glass", 12)], 2: [null, null, null] };
  // Furnace window: slots 0..2, then the bot's 36 slots as 3..38 (window slot 3 = inventory slot 9).
  function windowFor(id) {
    const fs = furnaces[id];
    const w = { type: "minecraft:furnace", inventoryStart: 3, inventoryEnd: 39, selectedItem: null };
    w.slots = new Proxy([], { get: (_, k) => { if (k === "length") return 39; const n = Number(k); if (!Number.isInteger(n)) return undefined; return n < 3 ? fs[n] : bot.inventory.slots[n + 6]; } });
    w.set = (n, v) => { if (n < 3) fs[n] = v; else bot.inventory.slots[n + 6] = v; };
    return w;
  }
  const C = {
    fp: i => i && i.fp, playerSlots: w => Array.from({ length: 36 }, (_, i) => i + 3),
    assertWindow: (b, w) => { if (b.currentWindow !== w) throw new Error("closed"); }, canCloseWindow: () => true, closeWindow: async (b, w) => { b.currentWindow = null; },
    async shiftPickup(b, w, s) { const it = w.slots[s]; w.set(s, null); addInv(it.name, it.count); return it.count; },
    async moveSlots(b, w, src, targets, n, f) { const it = w.slots[src]; assert.ok(it && it.count >= n); const t = targets[0]; const cur = w.slots[t]; if (cur) { assert.equal(cur.name, it.name); cur.count += n; } else w.set(t, item(it.name, n)); it.count -= n; if (!it.count) w.set(src, null); }
  };
  const dumped = {};
  const S = {
    version: 1, plainItem: () => true, hasHold: () => false, prepare: async () => {}, selectSafeHand: async () => 0, clicks: () => C,
    hasCargo: b => b.inventory.slots.some((i, s) => s >= 9 && s !== 36 && i),
    returnInventory: async () => ({ remaining: 0, message: "ok" }),
    stock: n => storage[n] || 0, totals: n => n === "stone" ? 0 : 0,
    async withdraw(b, name, n) { const t = Math.min(n, storage[name] || 0); storage[name] -= t; addInv(name, t); return { taken: t, short: n - t, chests: [] }; },
    async depositToDropoff(b, { keep }) { let stored = 0; for (let s = 9; s < 45; s++) { const i = b.inventory.slots[s]; if (!i || keep(i, s)) continue; dumped[i.name] = (dumped[i.name] || 0) + i.count; stored += i.count; b.inventory.slots[s] = null; } return { stored, left: 0, chest: "dumpchest" }; }
  };
  return { bot, S, furnaces, windowFor, storage, dumped, invCount };
}

test("a run takes input and fuel from storage, loads furnaces, collects output and dumps it", async () => {
  const w = fakeWorld();
  const fo = require.resolve("../src/furnace-open");
  require.cache[fo] = { id: fo, filename: fo, loaded: true, exports: { openFurnace: async (bot, f) => { const win = w.windowFor(f.id); bot.currentWindow = win; return win; } } };
  const { runCycle } = require("../src/cycle");
  const { DatabaseSync } = require("node:sqlite"); const d = new DatabaseSync(":memory:");
  d.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)");
  const store = require("../src/store").create({ prepare: s => d.prepare(s) });
  store.addFurnace({ x: 1, y: 64, z: 0 }); store.addFurnace({ x: 2, y: 64, z: 0 });
  store.addRule({ type: "order", output: "stone", amount: 20 });
  store.addRule({ type: "all", input: "sand" });
  const ctx = { bot: { getBot: () => w.bot, goals: {} }, bots: { notify() {}, storageBotId: () => 1 }, log() {}, navigation: { navigate: async () => {} },
    cancellation: { check() {}, sleep: async () => {}, CancelledError: class extends Error {} } };
  const r = await runCycle({ ctx, store, storage: () => w.S });
  assert.deepEqual(r.problems, []);
  // The order (20 cobblestone) is spread over both furnaces in whole coal units: 16 + 4.
  // Sand waits for a free furnace.
  const f1 = w.furnaces[1], f2 = w.furnaces[2];
  const loadsNow = [f1[0], f2[0]].map(s => s && `${s.count} ${s.name}`).sort();
  assert.deepEqual(loadsNow, ["16 cobblestone", "4 cobblestone"]);
  assert.ok(f1[1] && f2[1], "both fuelled");
  assert.equal(f1[1].count + f2[1].count, 2 + 1);
  assert.equal(w.dumped.glass, 12, "the glass already in furnace 1 went to the dumpchest");
  assert.equal(w.storage.sand, 200);
  assert.equal(w.invCount("bread"), 10, "hand food stays");
  const order = store.rules().find(x => x.type === "order");
  assert.equal(order.loaded, 20); assert.equal(order.status, "smelting");
  const all = store.rules().find(x => x.type === "all");
  assert.equal(all.smelted, 12);
  // Later: the order's stone comes out and the order completes.
  const outs = {};
  for (const fid of [1, 2]) {
    const n = w.furnaces[fid][0].count; outs[fid] = n;
    w.furnaces[fid][0] = null; w.furnaces[fid][2] = { name: "stone", count: n, type: 5, fp: "stone" };
  }
  store.saveFurnaces(store.furnaces().map(f => ({ ...f, state: { ...f.state, eta: 0, input: null, output: { name: "stone", count: outs[f.id] } } })));
  await runCycle({ ctx, store, storage: () => w.S });
  const done = store.rules().find(x => x.type === "order");
  assert.equal(done.collected, 20); assert.equal(done.status, "done");
  assert.equal(w.dumped.stone, 20);
  d.close();
});

test("source: whole network by default, or one chosen chest (needs storage 1.18.0)", async () => {
  const { sourceOf, chestPick } = require("../src/cycle");
  const newS = { async withdraw(bot, name, count, { chestIds } = {}) { return chestIds; } };
  const oldS = { async withdraw(bot, name, count, { plain } = {}) { return plain; } };
  assert.equal(chestPick(newS), true); assert.equal(chestPick(oldS), false);
  assert.deepEqual(sourceOf({ source: "network" }, oldS).opts, { plain: true });
  assert.deepEqual(sourceOf({ source: "chest", sourceChestId: 7 }, newS).opts, { plain: true, chestIds: [7] });
  assert.throws(() => sourceOf({ source: "chest", sourceChestId: 7 }, oldS), /1\.18\.0/);
  // A run with a chosen chest asks storage for that chest only.
  const w = fakeWorld();
  const seen = [];
  const withdraw = w.S.withdraw;
  w.S.withdraw = async (bot, name, n, opts = {}) => { /* chestIds */ seen.push([name, opts.chestIds]); return withdraw(bot, name, n); };
  const stock = w.S.stock; w.S.stock = (n, opts = {}) => { seen.push(["stock", opts.chestIds]); return stock(n); };
  const { runCycle } = require("../src/cycle");
  const { DatabaseSync } = require("node:sqlite"); const d = new DatabaseSync(":memory:");
  d.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)");
  const store = require("../src/store").create({ prepare: s => d.prepare(s) });
  assert.throws(() => store.setConfig({ source: "chest" }), /Pick the chest/);
  store.setConfig({ source: "chest", sourceChestId: 42 });
  store.addFurnace({ x: 1, y: 64, z: 0 }); store.addRule({ type: "all", input: "sand" });
  const ctx = { bot: { getBot: () => w.bot, goals: {} }, bots: { notify() {}, storageBotId: () => 1 }, log() {}, navigation: { navigate: async () => {} },
    cancellation: { check() {}, sleep: async () => {}, CancelledError: class extends Error {} } };
  await runCycle({ ctx, store, storage: () => w.S });
  assert.ok(seen.length && seen.every(([, ids]) => ids?.[0] === 42), JSON.stringify(seen));
  assert.ok(seen.some(([n]) => n === "sand"));
  d.close();
});

test("another bot smelts: takes from the chests itself, reports each chest to storage, dumps the results", async () => {
  const { fakeTable, makeItem } = require("./fake-window");
  const reg = require("minecraft-data")("1.21.4");
  const inv = Array(46).fill(null);
  inv[36] = makeItem(reg, "bread", 10); inv[37] = makeItem(reg, "diamond_pickaxe", 1);
  const net = [{ id: 11, name: "Auto chest", detected_name: "sandbox", x: 5, y: 64, z: 0, slots: Array(27).fill(null) }];
  net[0].slots[0] = makeItem(reg, "sand", 64); net[0].slots[1] = makeItem(reg, "sand", 40); net[0].slots[2] = makeItem(reg, "coal", 20);
  const dump = Array(27).fill(null);
  const furnace = [null, null, makeItem(reg, "glass", 7)];
  const bot = { entity: { position: { x: 0, y: 64, z: 0 } }, registry: reg, quickBarSlot: 0, inventory: { slots: inv }, currentWindow: null,
    setQuickBarSlot(q) { this.quickBarSlot = q; }, closeWindow() { this.currentWindow = null; } };
  const attach = t => { bot.clickWindow = t.bot.clickWindow; bot._syncWindow = t.bot._syncWindow; bot.supportFeature = t.bot.supportFeature; bot.currentWindow = t.w; return t.w; };
  const fo = require.resolve("../src/furnace-open");
  require.cache[fo] = { id: fo, filename: fo, loaded: true, exports: { openFurnace: async () => attach(fakeTable(reg, { inv, own: furnace, start: 3, type: "minecraft:furnace", ignore: 0.15, seed: 7 })) } };
  delete require.cache[require.resolve("../src/ops-bot")]; delete require.cache[require.resolve("../src/cycle")];
  const { botOps } = require("../src/ops-bot");
  const { runCycle } = require("../src/cycle");
  const reports = [];
  const count = (arr, n) => arr.reduce((a, x) => a + (x?.name === n ? x.count : 0), 0);
  const S = { version: 2, hasHold: () => false, plainItem: () => true,
    sources: (name, { chestIds } = {}) => net.filter(c => !chestIds || chestIds.includes(c.id)).flatMap(c => c.slots.map((it, slot) => it?.name === name ? { chest: c, slot, count: it.count, plain: true } : null).filter(Boolean)),
    stock: (name, o) => S.sources(name, o).reduce((a, r) => a + r.count, 0), totals: n => count(dump, n),
    dropoffChest: () => ({ id: 99, name: "dumpchest", detected_name: "dumpchest", x: 9, y: 64, z: 0 }),
    reportContents: (id, items, { by }) => { reports.push({ id, by, sand: items.filter(i => i.name === "sand").reduce((a, i) => a + i.count, 0) }); return {}; },
    async withdraw() { throw new Error("the storage bot's withdraw must not be used"); } };
  const { DatabaseSync } = require("node:sqlite"); const d = new DatabaseSync(":memory:");
  d.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)");
  const store = require("../src/store").create({ prepare: s => d.prepare(s) });
  store.setConfig({ botId: 3 });
  store.addFurnace({ x: 1, y: 64, z: 0 }); store.addRule({ type: "order", output: "glass", amount: 50 });
  const notes = [];
  const ctx = { bot: { getBot: () => null, goals: {} }, bots: { notify: (id, t) => notes.push([id, t]), storageBotId: () => 1 }, log() {} };
  const ops = botOps({ ctx, S, cfg: store.config(), bot, botId: 3, log() {}, delayMs: 0,
    open: (b, chest) => attach(fakeTable(reg, { inv, own: chest.id === 99 ? dump : net.find(c => c.id === chest.id).slots, start: 27, type: "minecraft:generic_9x3", ignore: 0.15, seed: 3 })) });
  const r = await runCycle({ ctx, store, storage: () => S, ops });
  assert.deepEqual(r.problems, [], r.message);
  assert.equal(count(furnace.slice(0, 1), "sand"), 50, "exactly the order's 50 sand loaded");
  assert.equal(furnace[1]?.name, "coal"); assert.equal(furnace[1].count, Math.ceil(50 / 8));
  assert.equal(count(net[0].slots, "sand"), 104 - 50, "taken from the network chest");
  assert.ok(reports.some(x => x.id === 11 && x.by === "smelting" && x.sand === 54), JSON.stringify(reports));
  assert.ok(reports.some(x => x.id === 99), "the dumpchest is reported too");
  assert.equal(count(dump, "glass"), 7, "smelted items into the dumpchest");
  assert.equal(count(inv, "bread"), 10); assert.equal(count(inv, "diamond_pickaxe"), 1);
  assert.equal(count(inv, "sand") + count(inv, "coal"), 0, "nothing left over in the bot");
  assert.ok(notes.every(([id]) => id === 3));
  assert.equal(store.rules()[0].loaded, 50);
  d.close();
});

test("a loaded furnace is collected once its smelt time is up (16 items: 160 s furnace, 80 s smoker)", () => {
  const { due, nextDue } = require("../src/planner");
  const t0 = Date.now();
  // As the cycle saves it right after loading 16 sand: output empty, eta = 16 x 10 s (+3 s).
  const loaded = F(1, "furnace", { input: { name: "sand", count: 16 }, fuel: { name: "coal", count: 2 }, output: null, visitedAt: t0, eta: t0 + 163000 });
  const smoker = F(2, "smoker", { input: { name: "beef", count: 16 }, fuel: { name: "coal", count: 2 }, output: null, visitedAt: t0, eta: t0 + 83000 });
  const run = now => plan({ rules: [], furnaces: [loaded, smoker], config: cfg, now, stockOf: () => 0, totalOf: () => 0 }).visit.map(v => [v.id, v.why]);
  assert.deepEqual(run(t0 + 60000), [], "still smelting: leave them");
  assert.deepEqual(run(t0 + 84000), [[2, "collect"]], "smoker done first");
  assert.deepEqual(run(t0 + 164000), [[1, "collect"], [2, "collect"]]);
  assert.equal(due(loaded, t0 + 164000), true); assert.equal(due(loaded, t0 + 100000), false);
  assert.equal(nextDue([loaded, smoker]), t0 + 83000);
});

test("the owner's example: a stack of iron goes 8 into each of 8 furnaces with 1 coal each", () => {
  const furnaces = [1, 2, 3, 4, 5, 6, 7, 8].map(i => F(i));
  const p = plan({ rules: [{ id: "o", type: "order", output: "iron_ingot", input: "*", amount: 64, loaded: 0, collected: 0, status: "waiting", enabled: true }],
    furnaces, config: cfg, stockOf: stockFrom({ raw_iron: 64, coal: 20 }), totalOf: () => 0 });
  for (const i of [1, 2, 3, 4, 5, 6, 7, 8]) { assert.equal(p.loads[i].count, 8, `furnace ${i}`); assert.equal(p.loads[i].fuel.count, 1); }
  assert.equal(p.fuel.coal, 8);
  // 20 items over 8 furnaces: whole coal units (8, 8, 4), not 20 split thin.
  const q = plan({ rules: [{ id: "o", type: "order", output: "iron_ingot", input: "*", amount: 20, loaded: 0, collected: 0, status: "waiting", enabled: true }],
    furnaces, config: cfg, stockOf: stockFrom({ raw_iron: 64, coal: 20 }), totalOf: () => 0 });
  assert.deepEqual(Object.values(q.loads).map(l => l.count), [8, 8, 4]);
  assert.equal(q.fuel.coal, 3);
});

test("loading an idle furnace that still holds 1 coal: the coal it burns at once counts, no false 'no fuel' problem", async () => {
  const w = fakeWorld();
  w.storage.coal = 0; w.storage.sand = 8;
  w.furnaces[1] = [null, { name: "coal", count: 1, type: 4, fp: "coal" }, null];
  delete w.furnaces[2];
  const fo = require.resolve("../src/furnace-open");
  require.cache[fo] = { id: fo, filename: fo, loaded: true, exports: { openFurnace: async (bot, f) => { const win = w.windowFor(f.id); bot.currentWindow = win; return win; } } };
  // The server lights the furnace the moment input lands: the coal leaves the fuel slot.
  const C = w.S.clicks(); const move = C.moveSlots;
  C.moveSlots = async (b, win, src, targets, n, f) => { await move(b, win, src, targets, n, f); if (targets[0] === 0 && win.slots[1]) { const c = win.slots[1]; c.count--; if (!c.count) win.set(1, null); } };
  w.S.clicks = () => C;
  for (const m of ["../src/cycle", "../src/ops-storage", "../src/ops-bot"]) delete require.cache[require.resolve(m)];
  const { runCycle } = require("../src/cycle");
  const { DatabaseSync } = require("node:sqlite"); const d = new DatabaseSync(":memory:");
  d.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)");
  const store = require("../src/store").create({ prepare: s => d.prepare(s) });
  store.addFurnace({ x: 1, y: 64, z: 0 });
  store.saveFurnaces(store.furnaces().map(f => ({ ...f, state: { input: null, fuel: { name: "coal", count: 1 }, output: null, visitedAt: Date.now(), eta: 0 } })));
  store.addRule({ type: "all", input: "sand" });
  const ctx = { bot: { getBot: () => w.bot, goals: {} }, bots: { notify() {}, storageBotId: () => 1 }, log() {}, navigation: { navigate: async () => {} },
    cancellation: { check() {}, sleep: async () => {}, CancelledError: class extends Error {} } };
  const r = await runCycle({ ctx, store, storage: () => w.S });
  assert.deepEqual(r.problems, []);
  assert.equal(w.furnaces[1][0].count, 8);
  const st = store.furnaces()[0].state;
  assert.equal(st.fuel, null); assert.equal(st.burn, 8);
  // Next plan: the running furnace's burning coal covers it, so no fuel visit.
  const p = plan({ rules: [], furnaces: store.furnaces().map(f => ({ ...f, state: { ...st, eta: Date.now() + 99999 } })), config: cfg, stockOf: () => 64, totalOf: () => 0 });
  assert.deepEqual(p.visit, []);
  d.close();
});
test("1.4.5: a plan reads each item's stock and total once, and plans the same", () => {
  const rules = [
    { id: "k", type: "keep", output: "glass", input: "*", target: 1000, enabled: true },
    { id: "o", type: "order", output: "stone", input: "*", amount: 100, loaded: 40, enabled: true, createdAt: "2026-01-01" },
    { id: "a", type: "all", input: "raw_iron", output: "iron_ingot", enabled: true }
  ];
  const furnaces = [F(1), F(2, "blast_furnace"), F(3), F(4, "smoker")];
  const stock = { sand: 2000, cobblestone: 500, coal: 100, raw_iron: 300 }, asked = new Map();
  const counted = (m, fn) => n => { m.set(n, (m.get(n) || 0) + 1); return fn(n); };
  const totals = new Map();
  const p = plan({ rules, furnaces, config: cfg, stockOf: counted(asked, stockFrom(stock)), totalOf: counted(totals, n => n === "glass" ? 900 : 0) });
  assert.ok([...asked.values()].every(n => n === 1), JSON.stringify([...asked]));
  assert.ok([...totals.values()].every(n => n === 1), JSON.stringify([...totals]));
  const q = plan({ rules, furnaces, config: cfg, stockOf: stockFrom(stock), totalOf: n => n === "glass" ? 900 : 0 });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(p)), JSON.parse(JSON.stringify(q)));
});
