// Run: NODE_PATH=<dir with vec3, minecraft-data, better-sqlite3> node --test test/
const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("events");
const { Vec3 } = require("vec3");
const Database = require("better-sqlite3");
const md = require("minecraft-data")("26.1");
const food = require("../src/food");
const store = require("../src/store");
const { createEater } = require("../src/eater");
const plugin = require("../index");
const wait = ms => new Promise(r => setTimeout(r, ms));

function item(name, count, slot, extra = {}) { return { name, count, slot, type: md.itemsByName[name]?.id ?? 1, stackSize: 64, ...extra }; }
function fakeBot(inv = []) {
  const bot = new EventEmitter();
  bot.registry = md;
  bot.entity = { position: new Vec3(0, 64, 0), onGround: true, velocity: { x: 0, z: 0 }, eyeHeight: 1.62 };
  bot.food = 20; bot.health = 20; bot.quickBarSlot = 0; bot.currentWindow = null;
  const slots = Array(46).fill(null);
  for (const i of inv) slots[i.slot] = i;
  bot.inventory = { slots, items: () => slots.filter((s, i) => s && i >= 9), emptySlotCount: () => slots.slice(9, 45).filter(s => !s).length };
  Object.defineProperty(bot, "heldItem", { get: () => slots[36 + bot.quickBarSlot] });
  bot.setQuickBarSlot = q => { bot.quickBarSlot = q; };
  bot.clickWindow = async (slot, idx, mode) => { if (mode !== 2) return; const a = slots[slot], b = slots[36 + idx]; slots[slot] = b ? { ...b, slot } : null; slots[36 + idx] = a ? { ...a, slot: 36 + idx } : null; };
  bot.ate = [];
  bot.consume = async () => {
    const h = slots[36 + bot.quickBarSlot]; bot.ate.push(h.name);
    bot.food = Math.min(20, bot.food + (md.foodsByName[h.name]?.foodPoints || 0));
    if (h.count > 1) h.count--; else slots[36 + bot.quickBarSlot] = null;
  };
  return bot;
}
const cfg = (o = {}) => ({ ...store.DEFAULTS, ...o });

test("food rules: plain only, most filling first, risky last, golden only at low health", () => {
  const bot = fakeBot([item("bread", 5, 10), item("cooked_beef", 3, 11), item("rotten_flesh", 9, 12), item("golden_apple", 2, 13), item("cooked_porkchop", 4, 14, { customName: "Kit food" })]);
  bot.food = 10;
  assert.equal(food.pick(bot, cfg()).name, "cooked_beef");
  bot.health = 5;
  assert.equal(food.pick(bot, cfg(), { lowHealth: true }).name, "golden_apple");
  assert.equal(food.count(bot, cfg()), 8, "bread + beef (rotten flesh is risky = not in the default set; golden + custom don't count)");
  // only rotten flesh ticked
  assert.equal(food.pick(bot, cfg({ foods: ["rotten_flesh"] })).name, "rotten_flesh");
  // full bar: nothing, unless low health and golden
  bot.food = 20; bot.health = 20;
  assert.equal(food.pick(bot, cfg()), null);
});

test("what a crew on its own still has to plant is no food and isn't cooked, unless the bot starves", () => {
  const bot = { food: 12, health: 20, torikPlants: () => new Set(["potato", "carrot"]), inventory: { items: () => [{ name: "potato", count: 9 }] } }, cfg = { ...require("../src/store").DEFAULTS, cookRaw: true }, has = n => food.allowedSet(cfg, bot).has(n);
  assert.ok(!has("carrot") && !has("potato") && has("bread") && has("baked_potato")); assert.equal(food.rawCount(bot, cfg), 0);
  bot.food = 0; assert.ok(has("carrot")); bot.food = 12; bot.torikPlants = () => new Set(); assert.ok(has("carrot")); assert.equal(food.rawCount(bot, cfg), 9);
});
test("store: validation and per-bot switch default on", () => {
  const db = new Database(":memory:"); db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)");
  const s = store.create(db);
  assert.equal(s.enabled(7), true);
  s.setEnabled(7, false); assert.equal(s.enabled(7), false);
  s.setEnabled(7, true); assert.equal(s.enabled(7), true);
  const c = s.setConfig({ eatAt: 12, source: "storage", foodChests: "1 2 3\n4 5 6", foods: ["minecraft:Cooked Beef"] });
  assert.deepEqual(c.foodChests, [{ x: 1, y: 2, z: 3 }, { x: 4, y: 5, z: 6 }]);
  assert.deepEqual(c.foods, ["cooked_beef"]);
  assert.equal(c.source, "foodchest", "old 'storage' source becomes Food chests + the storage option");
  assert.equal(c.useStorage, true);
  assert.equal(s.setConfig({ source: "home", useStorage: false }).useStorage, false);
  assert.equal(s.setConfig({ useStorage: true }).source, "home", "the option works with At home too");
  assert.throws(() => s.setConfig({ source: "moon" }), /home or foodchest/);
  assert.throws(() => s.setConfig({ eatAt: 25 }), /1 to 19/);
});

test("eater eats with a number-key swap into the hotbar and puts the old slot back", async () => {
  const bot = fakeBot([item("diamond_pickaxe", 1, 36), item("bread", 5, 20)]);
  bot.food = 12;
  const e = createEater({ bot, config: () => cfg(), enabled: () => true });
  await e.tick();
  assert.deepEqual(bot.ate, ["bread"]);
  assert.equal(bot.quickBarSlot, 0, "back to the pickaxe");
  assert.equal(bot.heldItem.name, "diamond_pickaxe");
});

test("eater waits while a container is open or a block is being broken", async () => {
  const bot = fakeBot([item("bread", 5, 36)]); bot.food = 5;
  const e = createEater({ bot, config: () => cfg(), enabled: () => true });
  bot.currentWindow = {}; await e.tick(); assert.equal(bot.ate.length, 0); assert.equal(e.state.status, "waiting");
  bot.currentWindow = null; bot.targetDigBlock = {}; await e.tick(); assert.equal(bot.ate.length, 0);
  bot.targetDigBlock = null; await e.tick(); assert.equal(bot.ate.length, 1);
});

test("a job that takes its tool back at the same moment: it tries again and still eats", async () => {
  const start = (slot, times) => {
    const bot = fakeBot([item("diamond_pickaxe", 1, 37), item("cooked_beef", 5, slot)]); bot.food = 10; bot.quickBarSlot = 0;
    const click = bot.clickWindow; let n = 0;
    const grab = () => { if (n++ < times) setTimeout(() => { bot.quickBarSlot = 1; }, 20); };
    bot.clickWindow = async (...a) => { await click(...a); grab(); }; const set = bot.setQuickBarSlot; bot.setQuickBarSlot = q => { set(q); if (q !== 1) grab(); };
    return { bot, e: createEater({ bot, config: () => cfg(), enabled: () => true }) };
  };
  let t = start(20, 1); assert.equal(await t.e.eatNow(), "cooked_beef", "the tool came while the food was moved into the empty place that was selected"); assert.deepEqual(t.bot.ate, ["cooked_beef"]);
  t = start(40, 2); assert.equal(await t.e.eatNow(), "cooked_beef", "taken back twice"); assert.equal(t.bot.ate.length, 1);
  t = start(40, 99); await assert.rejects(t.e.eatNow(), /couldn't get cooked_beef into the hand/); assert.deepEqual(t.bot.ate, [], "never eats something else");
});

test("eater off or managed: never eats", async () => {
  const bot = fakeBot([item("bread", 5, 36)]); bot.food = 5;
  let on = false;
  const e = createEater({ bot, config: () => cfg(), enabled: () => on, skip: () => null });
  await e.tick(); assert.equal(bot.ate.length, 0); assert.equal(e.state.status, "off");
  on = true;
  const m = createEater({ bot, config: () => cfg(), enabled: () => true, skip: () => "storage bot" });
  await m.tick(); assert.equal(bot.ate.length, 0); assert.equal(m.state.status, "managed");
});

test("out of food and hungry: one trip, then a cooldown", async () => {
  const bot = fakeBot([]); bot.food = 6;
  let trips = 0;
  const e = createEater({ bot, config: () => cfg(), enabled: () => true, tripCooldownMs: 60000,
    trip: async () => { trips++; bot.inventory.slots[20] = item("bread", 10, 20); return { took: 10, message: "took 10 food" }; } });
  await e.tick();
  assert.equal(trips, 1);
  assert.ok(bot.ate.length >= 1, "ate after the trip");
  // hurt but not hungry, no food: no trip
  const bot2 = fakeBot([]); bot2.food = 18; bot2.health = 5; let t2 = 0;
  const e2 = createEater({ bot: bot2, config: () => cfg(), enabled: () => true, trip: async () => { t2++; return {}; } });
  await e2.tick(); assert.equal(t2, 0);
  // failed trip: cooldown blocks the next tick
  const bot3 = fakeBot([]); bot3.food = 4; let t3 = 0;
  const e3 = createEater({ bot: bot3, config: () => cfg(), enabled: () => true, trip: async () => { t3++; return { took: 0, message: "no Food chest" }; } });
  await e3.tick(); await e3.tick(); assert.equal(t3, 1);
});

test("a gathering bot at home waits with eating, but doesn't starve there", async () => {
  const bot = fakeBot([item("bread", 9, 36)]); bot.food = 12; bot.health = 20;
  let home = true, trips = 0, c = cfg();
  const e = createEater({ bot, config: () => c, enabled: () => true, atRest: () => home, trip: async () => { trips++; return { took: 0 }; } });
  await e.tick(); assert.equal(bot.ate.length, 0); assert.equal(e.state.status, "resting");
  home = false; await e.tick(); assert.equal(bot.ate.length, 1, "out again: it eats"); home = true;
  bot.food = c.starveAt; await e.tick(); assert.equal(bot.ate.length, 2, "really hungry: also at home");
  bot.food = 12; bot.health = c.eatHealthAt; await e.tick(); assert.equal(bot.ate.length, 3, "hurt: also at home");
  bot.food = 12; bot.health = 20; await e.eatNow(); assert.equal(bot.ate.length, 4, "when the job asks for it");
  bot.food = 12; c = { ...c, restAtHome: false }; await e.tick(); assert.equal(bot.ate.length, 5, "switched off");
  c = cfg(); bot.inventory.slots.fill(null); bot.food = 12; await e.tick(); assert.equal(trips, 0, "no food trip while it rests");
  bot.food = 5; await e.tick(); assert.equal(trips, 1);
});

// ---- plugin wiring ----
function fakeCtx({ storageBotId = null } = {}) {
  const db = new Database(":memory:"); db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)");
  const routes = {}, connects = [], notes = [];
  const bots = [{ id: 1, name: "Crafty", state: { status: "online" } }, { id: 2, name: "Fisher", state: { status: "online" } }, { id: 3, name: "Store", state: { status: "online" } }];
  const ctx = {
    db, bot: { goals: {} }, log: () => {},
    bots: { list: () => bots, storageBotId: () => storageBotId, onConnect: fn => connects.push(fn), notify: (id, t, k) => notes.push([id, t, k]) },
    http: { get: (p, f) => routes["GET " + p] = f, put: (p, f) => routes["PUT " + p] = f, post: (p, f) => routes["POST " + p] = f },
    status: { add: () => {} }
  };
  return { ctx, routes, connects, notes };
}
async function call(routes, key, params = {}, body = {}) {
  let out, code = 200;
  await routes[key]({ params, body }, { json: v => { out = v; }, status: c => { code = c; return { json: v => { out = v; } }; } });
  return { code, out };
}

test("plugin: fishing bot out of food is paused, refilled and resumed; gathering makes its own trip; busy crafting waits", async () => {
  globalThis.TorikBotShared = {};
  const { ctx, routes, connects } = fakeCtx();
  plugin.init(ctx);
  const sh = globalThis.TorikBotShared;
  const log = [];
  sh.jobs = {
    fishing: { label: "Fishing", kind: "ongoing", has: id => id === 2, pause: async id => log.push(["pause", id]), resume: (id, o) => log.push(["resume", id, !!o.back]) },
    gathering: { label: "Gathering", kind: "ongoing", has: id => id === 3, pause: async () => {}, resume: () => {}, foodTrip: id => { log.push(["gatherTrip", id]); return true; } },
    crafting: { label: "Crafting", kind: "on-demand", has: id => id === 1, dumpTrip: id => busy ? Promise.resolve({}) : null }
  };
  let busy = true;
  const b1 = fakeBot([]), b2 = fakeBot([]), b3 = fakeBot([]);
  for (const b of [b1, b2, b3]) b.food = 5;
  connects[0](b1, { id: 1, name: "Crafty" }); connects[0](b2, { id: 2, name: "Fisher" }); connects[0](b3, { id: 3, name: "Store" });
  // No chests anywhere: the fishing trip finds nothing, but must pause and resume.
  await call(routes, "PUT /autoeat/config", {}, { foodChests: "0 64 2", starveAt: 0 });
  const r2 = await call(routes, "POST /autoeat/:id/refill", { id: "2" });
  assert.equal(r2.code, 200, JSON.stringify(r2.out));
  await wait(400);
  assert.deepEqual(log.filter(l => l[1] === 2).map(l => l[0]), ["pause", "resume"]);
  await call(routes, "POST /autoeat/:id/refill", { id: "3" }); await wait(50);
  assert.ok(log.some(l => l[0] === "gatherTrip" && l[1] === 3));
  // busy crafting bot: deferred, not paused
  await call(routes, "POST /autoeat/:id/refill", { id: "1" }); await wait(50);
  const v = await call(routes, "GET /autoeat/:id", { id: "1" });
  assert.equal(v.out.eater.status, "waiting");
  // switch off per bot
  const off = await call(routes, "POST /autoeat/:id/enabled", { id: "1" }, { on: false });
  assert.equal(off.out.enabled, false);
  assert.equal(sh.autoeat.enabled(1), false);
  assert.equal(await sh.autoeat.eatNow(b1), null);
  // A bot on its own: another plugin switches eating on, and a trip for food never touches a chest or the job.
  assert.equal(sh.autoeat.switchOn(1, "on its own"), true); assert.equal(sh.autoeat.switchOn(1), false); assert.equal(sh.autoeat.enabled(1), true);
  b2.torikAlone = () => true; log.length = 0; await call(routes, "POST /autoeat/:id/refill", { id: "2" }); await wait(100);
  assert.equal(log.some(l => l[0] === "pause"), false);
  plugin.shutdown();
});

test("plugin: storage settings for the storage bot follow the rules", async () => {
  globalThis.TorikBotShared = { storage: { sources: () => [] } };
  const { ctx, routes, connects } = fakeCtx({ storageBotId: 3 });
  plugin.init(ctx);
  const b3 = fakeBot([item("bread", 3, 36)]); b3.food = 3;
  connects[0](b3, { id: 3, name: "Store" });
  await call(routes, "PUT /autoeat/config", {}, { eatAt: 10, foods: ["bread", "cooked_beef"], source: "storage" });
  const st = globalThis.TorikBotShared.autoeat.storageSettings(3);
  assert.equal(st.threshold, 10); assert.equal(st.useStorage, true); assert.equal(st.enabled, true);
  assert.ok(st.exclusions.includes("apple") && !st.exclusions.includes("bread") && st.exclusions.includes("golden_apple"));
  await wait(1300);
  assert.equal(b3.ate.length, 0, "the storage bot's own eating is left to the storage plugin");
  plugin.shutdown();
});

test("restock takes allowed food from a Food chest and reports it to storage", async () => {
  const { createRestock } = require("../src/restock");
  const db = new Database(":memory:");
  db.exec("CREATE TABLE chests(id INTEGER PRIMARY KEY, x INT, y INT, z INT, role TEXT, name TEXT, detected_name TEXT, enabled INT)");
  db.prepare("INSERT INTO chests VALUES(5,3,64,0,'food','Food','Food',1)").run();
  const reports = [];
  const r = createRestock({ db, shared: () => ({ storage: { sources: () => [], reportContents: (id, items) => reports.push([id, items.map(i => `${i.count} ${i.name}`)]) } }) });
  const bot = fakeBot([]);
  // A window: chest slots 0-26 then inventory 27-62 (mirrors bot inventory 9-44).
  const w = { inventoryStart: 27, inventoryEnd: 63, slots: Array(63).fill(null), selectedItem: null };
  w.slots[0] = item("cooked_beef", 64, 0); w.slots[1] = item("rotten_flesh", 30, 1); w.slots[2] = item("golden_apple", 5, 2);
  bot.blockAt = p => ({ name: "chest", position: p, getProperties: () => ({}) });
  bot.world = null;
  bot.openContainer = async () => { bot.currentWindow = w; return w; };
  bot.closeWindow = () => { bot.currentWindow = null; };
  bot.clickWindow = async (slot, button, mode) => {
    if (mode === 1) { const it = w.slots[slot]; const to = [...Array(36).keys()].map(i => 27 + i).find(s => !w.slots[s]); w.slots[to] = { ...it, slot: to }; w.slots[slot] = null; }
    else if (mode === 0 && button === 1 && !w.selectedItem) { const it = w.slots[slot]; const half = Math.ceil(it.count / 2); w.selectedItem = { ...it, count: half }; it.count -= half; if (!it.count) w.slots[slot] = null; }
    else if (mode === 0 && button === 0 && w.selectedItem) { const t = w.slots[slot]; if (!t) { w.slots[slot] = { ...w.selectedItem, slot }; w.selectedItem = null; } else if (t.name === w.selectedItem.name) { t.count += w.selectedItem.count; w.selectedItem = null; } }
    else if (mode === 0 && button === 1 && w.selectedItem) { const t = w.slots[slot]; if (!t) w.slots[slot] = { ...w.selectedItem, count: 1, slot }; else t.count++; w.selectedItem.count--; if (!w.selectedItem.count) w.selectedItem = null; }
  };
  const c = { ...store.DEFAULTS, carry: 20 };
  // food.count reads bot.inventory: mirror window inventory back after closing
  const res = await r.restock(bot, c, { travel: false });
  const got = w.slots.slice(27).filter(Boolean);
  assert.equal(got.reduce((n, i) => n + (i.name === "cooked_beef" ? i.count : 0), 0), 20, JSON.stringify(got));
  assert.ok(!got.some(i => i.name === "golden_apple" || i.name === "rotten_flesh"));
  assert.equal(res.took, 20);
  assert.equal(reports[0][0], 5);
  assert.ok(reports[0][1].includes("44 cooked_beef"));
});

test("restock takes a little raw food along when the Food chest has nothing cooked", async () => {
  const { createRestock } = require("../src/restock");
  const db = new Database(":memory:");
  db.exec("CREATE TABLE chests(id INTEGER PRIMARY KEY, x INT, y INT, z INT, role TEXT, name TEXT, detected_name TEXT, enabled INT)");
  db.prepare("INSERT INTO chests VALUES(5,3,64,0,'food','Food','Food',1)").run();
  const reports = [];
  const r = createRestock({ db, shared: () => ({ storage: { sources: () => [], reportContents: (id, items) => reports.push([id, items.map(i => `${i.count} ${i.name}`)]) } }) });
  const bot = fakeBot([]);
  // A window: chest slots 0-26 then inventory 27-62 (mirrors bot inventory 9-44).
  const w = { inventoryStart: 27, inventoryEnd: 63, slots: Array(63).fill(null), selectedItem: null };
  w.slots[0] = item("cooked_beef", 64, 0); w.slots[1] = item("rotten_flesh", 30, 1); w.slots[2] = item("golden_apple", 5, 2);
  bot.blockAt = p => ({ name: "chest", position: p, getProperties: () => ({}) });
  bot.world = null;
  bot.openContainer = async () => { bot.currentWindow = w; return w; };
  bot.closeWindow = () => { bot.currentWindow = null; };
  bot.clickWindow = async (slot, button, mode) => {
    if (mode === 1) { const it = w.slots[slot]; const to = [...Array(36).keys()].map(i => 27 + i).find(s => !w.slots[s]); w.slots[to] = { ...it, slot: to }; w.slots[slot] = null; }
    else if (mode === 0 && button === 1 && !w.selectedItem) { const it = w.slots[slot]; const half = Math.ceil(it.count / 2); w.selectedItem = { ...it, count: half }; it.count -= half; if (!it.count) w.slots[slot] = null; }
    else if (mode === 0 && button === 0 && w.selectedItem) { const t = w.slots[slot]; if (!t) { w.slots[slot] = { ...w.selectedItem, slot }; w.selectedItem = null; } else if (t.name === w.selectedItem.name) { t.count += w.selectedItem.count; w.selectedItem = null; } }
    else if (mode === 0 && button === 1 && w.selectedItem) { const t = w.slots[slot]; if (!t) w.slots[slot] = { ...w.selectedItem, count: 1, slot }; else t.count++; w.selectedItem.count--; if (!w.selectedItem.count) w.selectedItem = null; }
  };
  const c = { ...store.DEFAULTS, carry: 20 };
  // food.count reads bot.inventory: mirror window inventory back after closing
  w.slots[0] = item("beef", 64, 0);
  bot.inventory.items = () => w.slots.slice(27).filter(Boolean);
  const res = await r.restock(bot, c, { travel: false });
  assert.equal(res.took, 0, "it isn't food to carry"); assert.equal(res.raw, 20); assert.match(res.message, /only raw food/);
  assert.equal(food.rawCount(bot, c), 20); assert.ok(reports.at(-1)[1].includes("44 beef"));
  assert.equal((await r.restock(bot, c, { travel: false })).raw, undefined, "and not again and again");
});

test("storage network option: off by default; on = storage chests with allowed food after Food chests, up to storageRange", () => {
  const { createRestock } = require("../src/restock");
  const db = new Database(":memory:");
  db.exec("CREATE TABLE chests(id INTEGER PRIMARY KEY, x INT, y INT, z INT, role TEXT, name TEXT, detected_name TEXT, enabled INT)");
  db.prepare("INSERT INTO chests VALUES(5,40,64,0,'food','Food','Food',1)").run();
  const chests = { 7: { id: 7, x: 5, y: 64, z: 0, role: "storage", name: "Storage A" }, 8: { id: 8, x: 100, y: 64, z: 0, role: "storage", name: "Storage far" }, 9: { id: 9, x: 300, y: 64, z: 0, role: "storage", name: "Too far" } };
  const index = { bread: [7, 9], cooked_beef: [8], rotten_flesh: [7], golden_apple: [7] };
  const asked = [];
  const sources = name => { asked.push(name); return (index[name] || []).map(id => ({ chest: chests[id], count: 20, plain: true })); };
  const r = createRestock({ db, shared: () => ({ storage: { sources } }) });
  const bot = fakeBot([]);
  const off = r.candidates(bot, cfg());
  assert.deepEqual(off.map(c => c.label), ["Food"], "option off: Food chests only");
  const on = r.candidates(bot, cfg({ useStorage: true }));
  assert.deepEqual(on.map(c => c.label), ["Food", "Storage A", "Storage far", "Too far"], "Food chest first even though Storage A is nearer");
  assert.ok(!asked.includes("golden_apple") && !asked.includes("rotten_flesh"), "never looks up golden apples or risky food (default list)");
  const near = on.filter(c => c.pos.distanceTo(bot.entity.position) <= c.range).map(c => c.label);
  assert.deepEqual(near, ["Food", "Storage A", "Storage far"], "storage chests count up to 128 blocks, Food chests up to 64");
  const rows = r.storageFood(bot, cfg());
  assert.equal(rows.reduce((n, x) => n + x.count, 0), 60);
});

test("a bot of a crew on its own only looks into that crew's own storage", () => {
  const { createRestock } = require("../src/restock");
  const db = new Database(":memory:"); db.exec("CREATE TABLE chests(id INTEGER, x INTEGER, y INTEGER, z INTEGER, role TEXT, name TEXT, detected_name TEXT, enabled INTEGER)"); db.prepare("INSERT INTO chests VALUES(1,2,64,0,'food','Food','Food',1)").run();
  const api = at => ({ sources: n => n === "bread" ? [{ chest: { id: 9, ...at, role: null }, count: 10 }] : [] }), r = createRestock({ db, shared: () => ({ storage: api({ x: 3, y: 64, z: 0 }) }) }), bot = fakeBot([]), c = cfg({ useStorage: true, foodChests: [{ x: 4, y: 64, z: 0 }] });
  const at = () => r.candidates(bot, c).map(s => s.pos.x).sort(); assert.deepEqual(at(), [2, 3, 4]);
  bot.torikAlone = () => true; bot.torikStorage = () => null; assert.deepEqual(at(), []); assert.deepEqual(r.homeContainers(bot, c), []);
  bot.torikStorage = () => api({ x: 7, y: 64, z: 0 }); assert.deepEqual(at(), [7]);
});

test("1.3.0: a job that is switched on but idle (busy() false) doesn't put the food trip off; mid-run it does, and a starving bot takes food close by", async () => {
  globalThis.TorikBotShared = {};
  const { ctx, routes, connects } = fakeCtx();
  plugin.init(ctx);
  const sh = globalThis.TorikBotShared;
  let mid = false;
  const log = [];
  sh.jobs = {
    anvil: { label: "Auto anvil", kind: "on-demand", has: id => id === 1, busy: () => mid, dumpTrip: () => Promise.resolve({}) },
    xpfarm: { label: "XP farm", kind: "ongoing", has: id => id === 1, pause: async () => log.push("pause"), resume: () => log.push("resume") }
  };
  const b1 = fakeBot([]); b1.food = 10;
  connects[0](b1, { id: 1, name: "Anvil" });
  await call(routes, "PUT /autoeat/config", {}, { foodChests: "0 64 2", starveAt: 6 });
  // idle anvil: the trip runs (XP farm paused and resumed around it)
  await call(routes, "POST /autoeat/:id/refill", { id: "1" }); await wait(400);
  assert.deepEqual(log, ["pause", "resume"]);
  // mid-order, not starving: deferred
  mid = true; log.length = 0;
  await call(routes, "POST /autoeat/:id/refill", { id: "1" }); await wait(200);
  assert.deepEqual(log, []);
  let v = await call(routes, "GET /autoeat/:id", { id: "1" });
  assert.equal(v.out.eater.status, "waiting");
  assert.match(v.out.eater.detail, /busy with Auto anvil/);
  // mid-order and starving: takes food close by at a quiet moment (the fake chest can't open, so it reports that)
  b1.food = 4;
  await call(routes, "POST /autoeat/:id/refill", { id: "1" }); await wait(2600);
  v = await call(routes, "GET /autoeat/:id", { id: "1" });
  assert.deepEqual(log, [], "never pauses the busy job");
  assert.match(v.out.eater.lastTrip?.message || "", /nothing close by|found no allowed food/);
  plugin.shutdown();
});

test("who rests at home: bots that gather, where Combat says or near core's home spot", async () => {
  const { ctx, routes, connects } = fakeCtx(); plugin.init(ctx);
  const sh = globalThis.TorikBotShared, status = async id => (await call(routes, "GET /autoeat/:id", { id: String(id) })).out.eater.status;
  sh.jobs = { gathering: { label: "Gathering", has: id => id === 1 } }; sh.gathering = { onRequest: id => id === 2 };
  let near = true; sh.combat = { isResting: () => near };
  const bots = [1, 2, 3].map(id => { const b = fakeBot([]); b.food = 12; connects[0](b, { id, name: "B" + id }); return b; });
  await wait(1100); assert.equal(await status(1), "resting"); assert.equal(await status(2), "resting"); assert.notEqual(await status(3), "resting");
  near = false; await wait(1100); assert.notEqual(await status(1), "resting");
  delete sh.combat; const { homeOf } = require("../src/core-lib")("home"); assert.equal(homeOf(bots[0]), null); await wait(1100); assert.notEqual(await status(1), "resting", "no home known");
  bots[0].torikHome = () => ({ x: 0, y: 64, z: 0 }); await wait(1100); assert.notEqual(await status(1), "resting", "a build of its own isn't the base");
  plugin.shutdown(); delete sh.jobs; delete sh.gathering;
});

// the Food chest held only potatoes, Storage had carrots, and the storage bot, which takes food from the Food chest only, ate neither.
test("plugin: raw food is only barred by ready food the storage bot may fetch", async () => {
  globalThis.TorikBotShared = { storage: { sources: n => n === "carrot" ? [{ count: 99, chest: { id: 2, x: 3, y: 64, z: 0, role: "storage" } }] : [] } };
  const { ctx, routes, connects } = fakeCtx({ storageBotId: 3 }); plugin.init(ctx);
  const A = globalThis.TorikBotShared.autoeat, barred = async (id, useStorage) => { await call(routes, "PUT /autoeat/config", {}, { foods: ["potato", "carrot"], source: "foodchest", useStorage, cookRaw: true }); connects[0](fakeBot([]), { id, name: `S${id}` }); return A.storageSettings(id).exclusions.includes("potato"); };
  try { assert.equal(await barred(3, false), false); assert.equal(await barred(4, true), true); assert.ok(A.storageSettings(4).raw.includes("potato")); } finally { plugin.shutdown(); }
});
test("ready food in a Food chest is within the storage bot's reach", () => {
  const { createRestock } = require("../src/restock"), db = new Database(":memory:");
  db.exec("CREATE TABLE chests(id INTEGER PRIMARY KEY, x INT, y INT, z INT, role TEXT, name TEXT, detected_name TEXT, enabled INT, last_scanned_at TEXT); CREATE TABLE chest_contents(chest_id INT, item_name TEXT); INSERT INTO chests VALUES(5,3,64,0,'food','Food','Food',1,'x'); INSERT INTO chest_contents VALUES(5,'potato')");
  const r = createRestock({ db, shared: () => ({}) }), c = cfg({ foods: ["potato", "carrot"], cookRaw: true, useStorage: false });
  assert.equal(r.readyNear(fakeBot([]), c), false); db.exec("INSERT INTO chest_contents VALUES(5,'carrot')"); assert.equal(r.readyNear(fakeBot([]), c), true);
});
