// Raw food gets cooked: the rules, the order to Smelting, and a real bot at furnaces on the small test server.
const test = require("node:test"), assert = require("node:assert"), { Vec3 } = require("vec3");
const md = require("minecraft-data")("26.1"), { goals } = require("mineflayer-pathfinder");
const food = require("../src/food"), store = require("../src/store"), { createCook } = require("../src/cook"), { createKitchen } = require("../src/kitchen"), { createEater } = require("../src/eater");
const cfg = (o = {}) => ({ ...store.DEFAULTS, ...o }), wait = ms => new Promise(r => setTimeout(r, ms));
const bag = (list, o = {}) => { let slot = 9; const slots = Array(46).fill(null); for (const [name, count] of Object.entries(list)) { slots[slot] = { name, count, slot, type: md.itemsByName[name].id, stackSize: 64 }; slot++; } return { registry: md, food: 12, health: 20, quickBarSlot: 0, entity: { position: new Vec3(0, 64, 0) }, inventory: { slots, items: () => slots.filter(Boolean) }, ...o }; };

test("raw food is eaten only by a bot that would starve or die, and cooked food always comes first", () => {
  const b = bag({ beef: 10, melon_slice: 4 });
  assert.equal(food.pick(b, cfg()).name, "melon_slice"); assert.equal(food.count(b, cfg()), 4); assert.equal(food.rawCount(b, cfg()), 10);
  const raw = bag({ beef: 10, potato: 3 }); assert.equal(food.pick(raw, cfg()), null, "hungry, but not starving");
  raw.food = 6; assert.equal(food.pick(raw, cfg()).name, "beef"); raw.food = 12; raw.health = 13; assert.equal(food.pick(raw, cfg()), null); raw.health = 12; assert.equal(food.pick(raw, cfg()).name, "beef", "badly hurt");
  raw.health = 20; assert.equal(food.pick(raw, cfg({ cookRaw: false })).name, "beef", "switched off: as before"); assert.equal(food.count(raw, cfg({ cookRaw: false })), 13);
  const hen = bag({ chicken: 5 }, { food: 6 }); assert.equal(food.pick(hen, cfg()), null); hen.food = 2; assert.equal(food.pick(hen, cfg()).name, "chicken", "the very last thing"); assert.equal(food.rawCount(hen, cfg()), 5);
  const last = bag({ rotten_flesh: 5, spider_eye: 2 }, { food: 3 }); assert.equal(food.pick(last, cfg()), null); last.food = 2; assert.equal(food.pick(last, cfg()).name, "rotten_flesh", "rather than starve"); const some = bag({ rotten_flesh: 5, bread: 1 }, { food: 0 }); assert.equal(food.pick(some, cfg()).name, "bread");
  assert.equal(food.count(bag({ cooked_beef: 3 }), cfg({ foods: ["beef"] })), 3, "raw beef ticked: it eats it cooked");
  assert.deepEqual([...food.keepSlots(bag({ beef: 10, bread: 4 }), cfg())], [10], "raw food goes to storage when there is something else");
  assert.deepEqual([...food.keepSlots(bag({ beef: 10 }), cfg())], [9]);
});

test("the eater looks for cooked food first and eats raw when it starves", async () => {
  const b = bag({ beef: 10 }); let trips = 0; b.ate = 0; b.setQuickBarSlot = q => { b.quickBarSlot = q; };
  b.clickWindow = async (s, q) => { const t = b.inventory.slots; [t[s], t[36 + q]] = [t[36 + q], t[s]]; if (t[36 + q]) t[36 + q].slot = 36 + q; };
  Object.defineProperty(b, "heldItem", { get: () => b.inventory.slots[36 + b.quickBarSlot] }); b.consume = async () => { b.ate++; b.food += 3; };
  const said = [], e = createEater({ bot: b, config: () => cfg(), enabled: () => true, trip: async () => { trips++; return { deferred: true, message: "busy" }; }, notify: t => said.push(t) });
  await e.tick(); assert.equal(trips, 1); assert.equal(b.ate, 0); assert.match(said[0], /only raw food \(10\)/);
  b.food = 5; await e.tick(); assert.equal(b.ate, 1); await e.tick(); assert.equal(b.ate, 1, "not starving any more");
});

test("a bot that can't get anything cooked eats raw food like any other", async () => {
  const crew = bag({ beef: 10, chicken: 3 }, { torikAlone: () => true, food: 14 });
  assert.equal(food.pick(crew, cfg()).name, "beef", "on its own: at the normal level"); assert.equal(food.supply(crew, cfg()), 10); assert.equal(food.count(crew, cfg()), 0);
  crew.torikCooking = true; assert.equal(food.pick(crew, cfg()), null, "the meal is on the fire"); crew.health = 12; assert.equal(food.pick(crew, cfg()).name, "beef", "hurt: no waiting"); crew.torikCooking = false; crew.health = 20;
  crew.inventory.slots[20] = { name: "bread", count: 1, slot: 20, type: 1, stackSize: 64 }; assert.equal(food.pick(crew, cfg()).name, "bread");
  const bot = o => { const b = bag({ beef: 10 }, o); b.ate = 0; b.setQuickBarSlot = q => { b.quickBarSlot = q; };
    b.clickWindow = async (s, q) => { const t = b.inventory.slots; [t[s], t[36 + q]] = [t[36 + q], t[s]]; if (t[36 + q]) t[36 + q].slot = 36 + q; if (t[s]) t[s].slot = s; };
    Object.defineProperty(b, "heldItem", { get: () => b.inventory.slots[36 + b.quickBarSlot] }); b.consume = async () => { b.ate++; b.food = Math.min(20, b.food + 3); }; return b; };
  const eater = (b, trip, c = cfg(), now) => createEater({ bot: b, config: () => c, enabled: () => true, trip, ...(now && { now }) });
  let trips = 0; const a = bot({ torikAlone: () => true }); await eater(a, async () => { trips++; return {}; }).tick(); assert.equal(a.ate, 1); assert.equal(trips, 0, "no trip for it");
  const none = bot({}); await eater(none, async () => ({ took: 0, message: "no chest" })).tick(); assert.equal(none.ate, 3, "the trip brought nothing: raw until it is full");
  const bad = bot({}), e = eater(bad, async () => { throw new Error("no way"); }); await e.tick(); await e.tick(); assert.equal(bad.ate, 1);
  const off = bot({}), f = eater(off, null, cfg({ tripWhenOut: false })); await f.tick(); await f.tick(); assert.equal(off.ate, 1, "trips are off");
  let t = 1e6; const busy = bot({}), g = eater(busy, async () => ({ deferred: true, message: "busy" }), cfg(), () => t);
  await g.tick(); t += 4 * 60000; await g.tick(); assert.equal(busy.ate, 0, "it waits for its job a while"); t += 60000; await g.tick(); await g.tick(); assert.equal(busy.ate, 1, "but not for ever");
  const hurt = bot({ food: 16, health: 15 }), h = eater(hurt, async () => ({})); await h.tick(); assert.equal(hurt.ate, 0); assert.equal(await h.eatNow(), "beef", "a job wants it to heal");
});

test("storage low on food: Smelting gets one order, only for what is missing, and never for potatoes", () => {
  const have = { beef: 500, chicken: 40, potato: 900, bread: 30, cooked_beef: 100 }, rules = [], mem = {}, seen = [];
  const smelting = { order: (output, amount, o) => { rules.push({ id: rules.length + 1, output, amount, loaded: 0, status: "waiting", ref: o.ref }); return { id: rules.length }; }, orderStatus: id => rules.find(r => r.id === id) || null, setOrderAmount: (id, n) => { const r = rules.find(r => r.id === id); r.amount = n; r.status = "waiting"; return true; } };
  let c = cfg(); const k = createKitchen({ config: () => c, shared: () => ({ storage: { stock: n => { seen.push(n); return have[n] || 0; }, totals: n => have[n] || 0 }, smelting }), read: n => mem[n], write: (n, v) => { mem[n] = v; }, foods: () => food.allowedSet(c, { registry: md }) });
  assert.deepEqual(k.check(), { item: "cooked_beef", count: 126, id: 1 }); assert.equal(k.check(), null, "one at a time"); assert.ok(!seen.includes("potato"));
  Object.assign(rules[0], { status: "done", loaded: 126 }); have.cooked_beef = 226; assert.equal(k.check(), null, "enough now");
  have.cooked_beef = 200; assert.equal(k.check().count, 26); assert.equal(rules.length, 1, "the same order, raised"); assert.equal(rules[0].amount, 152);
  rules.length = 0; have.cooked_beef = 0; c = cfg({ cookStock: 0 }); assert.equal(k.check(), null); c = cfg({ cookRaw: false }); assert.equal(k.check(), null); c = cfg(); assert.equal(k.check().count, 128);
});

test("the plugin: raw food from the chests only when nothing else is left, then it's cooked, also when another job asks", async () => {
  const plugin = require("../index"), Database = require("better-sqlite3"), db = new Database(":memory:"); db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)");
  const connect = [], routes = {}, http = k => (p, f) => { routes[`${k} ${p}`] = f; }, box = { ready: 5 }; globalThis.TorikBotShared = { storage: { sources: n => n === "bread" && box.ready ? [{ count: box.ready, chest: { id: 1, x: 2, y: 64, z: 0, role: "storage" } }] : [] } };
  plugin.init({ db, log() {}, bot: { goals }, status: {}, http: { get: http("get"), put: http("put"), post: http("post") }, bots: { list: () => [{ id: 1, name: "a", state: {} }], notify() {}, onConnect: f => connect.push(f), storageBotId: () => 1 } });
  try {
    const b = bag({ beef: 10 }, { once() {}, food: 20 }); connect[0](b, { id: 1 }); const A = globalThis.TorikBotShared.autoeat; await routes["put /autoeat/config"]({ body: { useStorage: true } }, { json() {}, status() { return this; } });
    assert.equal(A.foodCount(b), 0); assert.equal(A.rawCount(b), 10); assert.equal(A.isFood(b, { name: "beef" }), true, "still food: a job doesn't throw it away");
    assert.match((await A.cook(b, { check() {} })).message, /no free furnace/); assert.equal((await A.cook(b, { check() {} })).left, 10);
    assert.ok(A.storageSettings(1).exclusions.includes("beef"), "bread is there"); assert.ok(!A.storageSettings(1).exclusions.includes("bread"));
    b.inventory.slots.fill(null); b.emptySlotCount = () => 36; const r = await A.restock(b, { check() {} }); assert.equal(r.took, 0);
  } finally { plugin.shutdown(); delete globalThis.TorikBotShared; }
  // Its bag is empty and storage has only raw food: that is taken along, a little.
  const { createRestock } = require("../src/restock"), from = [], w = [{ chest: { id: 1, x: 2, y: 64, z: 0, role: "storage" }, count: 200 }];
  const r = createRestock({ shared: () => ({ storage: { sources: n => { from.push(n); return n === "beef" ? w : []; } } }) }), b = bag({});
  assert.equal(r.candidates(b, cfg({ useStorage: true })).length, 0); assert.equal(r.candidates(b, cfg({ useStorage: true }), { raw: true }).length, 1); assert.ok(!from.slice(0, -8).includes("beef"));
});

let support = null; try { support = { ...require("../../building/test/support/world"), ...require("../../building/test/support/benches") }; } catch {}
async function kitchen(fn, o = {}) {
  const at = [[4, 65, 4], [6, 65, 4], [8, 65, 4], [10, 65, 4]];
  const world = await support.createWorld({ ground: 64, size: 2, build: w => { for (const p of at.slice(0, o.ovens ?? 4)) w.set(...p, "furnace", { facing: "south" }); } }), log = support.addBenches(world, null, { ms: 900 });
  try {
    const bot = await world.join("cook", new Vec3(7.5, 65, 8.5)); await wait(500);
    const has = n => bot.inventory.items().reduce((a, i) => a + (i.name === n ? i.count : 0), 0), warned = [];
    const cooker = createCook({ goals, itemMs: { smoker: 40, furnace: 900 }, stepMs: 100, log: (l, t) => l === "warn" && warned.push(t), taken: () => o.taken || [] });
    await fn({ world, bot, log, has, warned, cooker, at });
  } finally { world.close(); }
}
const real = { timeout: 120000, skip: !support && "needs Base building's test server" };

test("a real bot cooks its raw food at several furnaces and takes all of it back", real, () => kitchen(async t => {
  t.world.give("cook", "beef", 30); t.world.give("cook", "chicken", 5); t.world.give("cook", "coal", 8); await wait(300);
  const said = [], r = await t.cooker.cook(t.bot, cfg(), { say: x => said.push(x) }); await wait(200);
  assert.equal(r.cooked, 35, JSON.stringify([r, t.warned])); assert.equal(r.left, 0); assert.equal(t.has("cooked_beef"), 30); assert.equal(t.has("cooked_chicken"), 5); assert.equal(t.has("beef"), 0); assert.equal(said.length, 1); assert.deepEqual(t.warned, []);
  assert.ok(t.has("coal") >= 3);
}));

test("furnaces in use, spoken for or without fuel are left alone", real, () => kitchen(async t => {
  t.world.give("cook", "raw_iron", 5); t.world.give("cook", "beef", 6); await wait(300);
  assert.match((await t.cooker.cook(t.bot, cfg())).message, /nothing to burn/); assert.equal(t.has("beef"), 6);
  t.world.give("cook", "oak_planks", 10); await wait(200);
  assert.match((await t.cooker.cook(t.bot, cfg(), { skip: [t.at[0], t.at[1]] })).message, /no free furnace/, "the third belongs to Smelting, the others are skipped");
  // Somebody's iron waits in the first one.
  const w = await t.bot.openBlock(t.bot.blockAt(new Vec3(...t.at[0]))), c = require("../src/clicks").create(t.bot, w, { delayMs: 20 }); await c.sync(); await c.fill(0, ["raw_iron"], 5); t.bot.closeWindow(w); await wait(200);
  const r = await t.cooker.cook(t.bot, cfg()); assert.equal(r.cooked, 6, JSON.stringify([r, t.warned])); assert.equal(t.has("raw_iron"), 0, "the iron stays in there");
}, { ovens: 3, taken: [{ x: 8, y: 65, z: 4 }] }));

test("others see which furnaces it cooks in, and one that is spoken for meanwhile is left alone", real, () => kitchen(async t => {
  t.world.give("cook", "beef", 30); t.world.give("cook", "coal", 8); await wait(300); let most = 0, theirs = [];
  const r = await t.cooker.cook(t.bot, cfg(), { skip: () => theirs, check: () => { const u = t.cooker.using(); most = Math.max(most, u.length); if (u.length && !theirs.length) theirs = t.at.filter(p => !u.some(q => String(q) === String(p))).slice(0, 2); } });
  assert.equal(r.cooked, 30, JSON.stringify([r, t.warned])); assert.equal(theirs.length, 2); assert.equal(most, 2, "two were free, two somebody took"); assert.deepEqual(t.cooker.using(), []);
}));

test("stopped half way: nothing stays behind in the furnaces", real, () => kitchen(async t => {
  t.world.give("cook", "beef", 30); t.world.give("cook", "coal", 8); await wait(300); let n = 0;
  await assert.rejects(t.cooker.cook(t.bot, cfg(), { check: () => { if (t.log.opened.length >= 3 && ++n > 3) throw new Error("stopped"); } }), /stopped/); await wait(300);
  assert.equal(t.has("beef") + t.has("cooked_beef"), 30, JSON.stringify([t.warned, t.bot.inventory.items().map(i => `${i.count} ${i.name}`), t.log.opened.length, t.bot.inventory.selectedItem?.name, t.bot.currentWindow?.slots.slice(0, 3).map(i => i && `${i.count} ${i.name}`)])); assert.ok(t.has("beef") > 0);
  assert.ok((await t.cooker.cook(t.bot, cfg())).cooked > 0, "the furnaces are free again");
}));
