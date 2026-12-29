// Buying from a made-up shop: the real store, worker and controller, a fake bot, chests and shop.
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (f, ms, ...a) => realTimeout(f, (ms || 0) / 40, ...a);   // the bot's pauses, 40 times shorter
const test = require("node:test");
const assert = require("node:assert");
const Database = require("better-sqlite3");
const { Vec3 } = require("vec3");
const reg = require("minecraft-data")("26.1");
const storeMod = require("../src/store");
const { createWorker } = require("../src/worker");
const { fakeTable, makeItem } = require("./helpers");
const ctlStore = require("../../controller/src/store");
const { createController } = require("../../controller/src/controller");

const GATHER = ["cobblestone", "oak_log", "sugar_cane", "raw_iron", "diamond"];
function setup({ blocks = 2000, boxed = 0, goods = { leather: 10 }, pays = 100, money = 0, lot = 1, buy = {}, inv = {}, extra = {}, db: old = null } = {}) {
  const db = old || new Database(":memory:");
  if (!old) db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)");
  const store = storeMod.create(db);
  store.setConfig({ botId: 1, clickDelayMs: 50, table: { x: 3, y: 64, z: 0 }, buy: { enabled: true, keep: 1000, daily: 64, ...buy } });
  const S = { t: Date.now(), money, spent: 0, sold: 0, bought: [], sales: [], looks: 0, unpacks: [], known: {}, buyFn: null, sellFn: null };
  const bot = { registry: reg, quickBarSlot: 0, entity: { position: new Vec3(0, 64, 0) }, inventory: { slots: Array(46).fill(null) }, currentWindow: null, food: 20, health: 20,
    supportFeature: f => f === "stateIdUsed", setQuickBarSlot(q) { this.quickBarSlot = q; }, blockAt: () => ({ name: "crafting_table" }),
    closeWindow(w) { if (w.type === "minecraft:crafting") for (let s = 1; s <= 9; s++) if (w.slots[s]) { give(w.slots[s].name, w.slots[s].count); w.slots[s] = null; } bot.currentWindow = null; } };
  const slots = bot.inventory.slots;
  for (const [i, [n, c]] of Object.entries(inv)) slots[i] = makeItem(reg, n, c);
  const heldOf = n => slots.reduce((a, x) => a + (x?.name === n ? x.count : 0), 0);
  function give(n, c) { const max = reg.itemsByName[n].stackSize; for (let i = 9; i <= 44 && c; i++) { if (slots[i] && slots[i].name !== n) continue; const have = slots[i]?.count || 0, k = Math.min(c, max - have); if (k > 0) { slots[i] = makeItem(reg, n, have + k); c -= k; } } return c; }
  function take(n, c) { let got = 0; for (let i = 9; i <= 44 && got < c; i++) if (slots[i]?.name === n) { const k = Math.min(c - got, slots[i].count); slots[i].count -= k; got += k; if (!slots[i].count) slots[i] = null; } return got; }
  const dump = Array(54).fill(null), chest = { id: 100, detected_name: "store", x: 4, y: 64, z: 4, slots: Array(54).fill(null) };
  let k = 0; const fill = (n, c) => { while (c > 0) { const m = Math.min(64, c); chest.slots[k++] = makeItem(reg, n, m); c -= m; } };
  fill("diamond_block", blocks); for (const [n, c] of Object.entries(extra)) fill(n, c);
  const inChest = (arr, n) => arr.reduce((a, x) => a + (x?.name === n ? x.count : 0), 0);
  S.boxed = boxed;
  const storage = { version: 3, hasHold: () => false,
    stock: n => inChest(chest.slots, n) + (n === "diamond_block" ? S.boxed : 0), totals: n => storage.stock(n) + (S.scanned === false ? 0 : inChest(dump, n)),
    sources: n => inChest(chest.slots, n) ? [{ chest, count: inChest(chest.slots, n) }] : [],
    unpack: (n, want) => { S.unpacks.push(want); return { task: 1, wait: async () => { S.boxed -= 640; fill(n, 640); return { status: "completed" }; } }; },
    reportContents() {}, bringToChests: () => [], deliver() { throw new Error("not used"); },
    dropoffChest: () => ({ id: 7, detected_name: "dumpchest", x: -2, y: 64, z: 0 }) };
  // The storage bot sorts the Drop-Off chest.
  S.sort = () => { for (let i = 0; i < 54; i++) if (dump[i]) { const at = chest.slots.findIndex(x => !x); chest.slots[at] = dump[i]; dump[i] = null; } };
  const shop = { version: 1,
    price: n => S.known[n] || null,
    look: async (id, { items }) => { S.looks++; if (S.lookFn) return S.lookFn(); for (const n of items) S.known[n] = { sells: n in goods, buyEach: goods[n] || null, sellEach: n === "diamond_block" ? pays : null, lot, at: S.t }; return { ok: true }; },
    balance: async () => S.hideMoney ? null : S.money, busy: () => false, spentToday: p => { assert.strictEqual(p, "crafting"); return S.spent; },
    sell: async (id, n, c, o) => { assert.strictEqual(o.purpose, "crafting"); if (S.sellFn) return S.sellFn(n, c); const sold = take(n, c); S.sales.push(sold); S.sold += sold; S.money += sold * pays; return { sold, earned: sold * pays }; },
    buy: async (id, n, c, o) => { if (S.buyFn) return S.buyFn(n, c, o); const real = goods[n], m = Math.ceil(c / lot) * lot;
      if (m * real > o.maxCost) return { got: 0, spent: 0, code: "price-changed" }; if (m * real > S.money) return { got: 0, spent: 0, code: "no-money" };
      S.money -= m * real; S.spent += m * real; give(n, m); S.bought.push([n, m]); return { got: m, spent: m * real }; } };
  const shared = globalThis.TorikBotShared = { storage, shop, jobs: { crafting: { label: "Crafting", kind: "on-demand", has: id => id === 1 } },
    gathering: { canGather: n => GATHER.includes(n), collect: async () => ({ ok: true }) }, smelting: { inputFor: n => ({ iron_ingot: "raw_iron", cooked_beef: "beef" })[n] || null } };
  const ctl = createController({ store: ctlStore.create(db), bots: () => [{ id: 1, name: "Crafter" }], botOf: () => bot, now: () => S.t });
  shared.controller = { version: 1, ...ctl };
  const worker = createWorker({ store, botOf: () => S.gone ? null : bot, botName: () => "Crafter", now: () => S.t, pause: async () => {},
    openWindow: (b, pos, what) => {
      const own = what === "dumpchest" ? dump : chest.slots;
      const t = what === "crafting table" ? fakeTable(reg, { inv: slots, start: 10 }) : fakeTable(reg, { inv: slots, own, start: 54, type: "minecraft:generic_9x6" });
      bot.clickWindow = t.bot.clickWindow; bot._syncWindow = t.bot._syncWindow; return (bot.currentWindow = t.w);
    } });
  // The same calls index.js publishes.
  shared.crafting = require("../src/buy-api").create({ store, worker, registry: () => reg });
  const run = async (n = 1) => { for (let i = 0; i < n; i++) { await ctl.tick(); await worker.tick(); await ctl.tick(); } };
  const inDump = n => inChest(dump, n);
  return { S, db, store, worker, ctl, storage, shop, shared, bot, run, inDump, heldOf, give, chest, stock: n => inChest(chest.slots, n) };
}
const last = s => s.store.orders(1000).slice(0).sort((a, b) => b.id - a.id)[0];

test("off by default: nothing is bought and the order says why", async () => {
  const s = setup({ buy: { enabled: false } });
  assert.strictEqual(storeMod.BUY.enabled, false);
  const o = s.store.add("book", 2);
  await s.run(2);
  assert.strictEqual(s.store.order(o.id).status, "failed");
  assert.match(s.store.order(o.id).message, /leather.*buying from the shop is off/i);
  assert.strictEqual(s.S.sold, 0);
});

test("books: only the leather is bought, with just enough diamond blocks, and the order goes on", async () => {
  const s = setup({ extra: { paper: 90 }, inv: { 36: ["diamond_pickaxe", 1], 37: ["bread", 9] } });
  const o = s.store.add("book", 25);   // 25 leather at 10 = 250: 3 blocks at 100
  await s.run(2);
  assert.match(s.store.order(o.id).message, /Waiting for Leather|buying/i);
  await s.run(2);
  assert.deepStrictEqual(s.S.bought, [["leather", 25]]);
  assert.strictEqual(s.S.sold, 3);
  assert.strictEqual(s.stock("diamond_block"), 1997);
  s.S.sort();
  await s.run(3);
  assert.strictEqual(s.store.order(o.id).status, "done", s.store.order(o.id).message);
  assert.strictEqual(s.inDump("book") + s.stock("book"), 25);
  assert.strictEqual(s.heldOf("diamond_pickaxe"), 1); assert.strictEqual(s.heldOf("bread"), 9);
  assert.strictEqual(s.S.bought.length, 1);
});

test("what the storage bot hasn't sorted yet isn't bought twice", async () => {
  const s = setup({ extra: { paper: 90 } });
  const o = s.store.add("book", 10);
  s.S.scanned = false;   // the Drop-Off chest wasn't looked into yet
  await s.run(12);
  assert.strictEqual(s.S.bought.length, 1);
  assert.strictEqual(s.store.order(o.id).status, "waiting");
  s.S.t += 5 * 60000; await s.run(3);
  assert.strictEqual(s.S.bought.length, 1);
  s.S.sort(); await s.run(3);
  assert.strictEqual(s.store.order(o.id).status, "done", s.store.order(o.id).message);
});

test("what already lies in the Drop-Off chest is taken off the purchase", async () => {
  const s = setup({ extra: { paper: 90 } });
  s.give("leather", 6);   // the bot empties its bag into the Drop-Off chest first
  s.store.add("leather", 1, { type: "buy" }); await s.run(1);
  const n = s.inDump("leather");
  s.store.add("book", 20); await s.run(3);
  assert.deepStrictEqual(s.S.bought.at(-1), ["leather", 20 - n]);
});

test("money the bot already has is used first", async () => {
  const s = setup({ money: 1000 });
  s.store.add("leather", 50, { type: "buy" });
  await s.run(1);
  assert.strictEqual(last(s).status, "done", last(s).message);
  assert.strictEqual(s.S.sold, 0);
  assert.strictEqual(s.S.money, 500);
});

test("the reserve stays: it waits for more blocks, boxed ones count and get unpacked", async () => {
  const s = setup({ blocks: 1001 });
  s.store.add("leather", 30, { type: "buy" });   // needs 3, may use 1: buys 10, then waits
  await s.run(1);
  assert.strictEqual(last(s).status, "waiting", last(s).message);
  assert.match(last(s).message, /1000 always stay/);
  assert.strictEqual(last(s).made, 10); assert.strictEqual(s.stock("diamond_block"), 1000);
  await s.run(3); assert.strictEqual(s.S.sold, 1);
  const b = setup({ blocks: 1, boxed: 1728 });
  b.store.add("leather", 30, { type: "buy" });
  await b.run(1);
  assert.strictEqual(last(b).status, "done", last(b).message);
  assert.deepStrictEqual(b.S.unpacks, [3]);
});

test("the daily limit: the rest is bought the next day, and standing rules go on meanwhile", async () => {
  const s = setup({ buy: { daily: 2 }, extra: { paper: 300, oak_log: 40 } });
  const o = s.store.add("book", 50);   // 500 of 200 allowed a day
  s.store.addRule({ type: "keep", output: "oak_planks", target: 8 });
  await s.run(4);
  assert.strictEqual(s.S.sold, 2);
  assert.strictEqual(s.S.bought.reduce((a, [, n]) => a + n, 0), 20);
  assert.match(last(s).item === "leather" ? last(s).message : s.store.orders().find(x => x.item === "leather").message, /limit is reached/);
  await s.run(3);
  assert.ok(s.store.orders().some(x => x.item === "oak_planks" && x.status === "done"), "the rule ran");
  for (let d = 0; d < 3; d++) { s.S.t += 24 * 3600000; s.S.spent = 0; s.S.sort(); await s.run(4); }
  s.S.sort(); await s.run(4);
  assert.strictEqual(s.S.bought.reduce((a, [, n]) => a + n, 0), 50);
  assert.strictEqual(s.S.sold, 5);
  assert.strictEqual(s.store.order(o.id).status, "done", s.store.order(o.id).message);
});

test("money already on the bot counts against the limit too", async () => {
  const s = setup({ money: 100000, buy: { daily: 1 } });
  s.store.add("leather", 50, { type: "buy" }); await s.run(1);
  assert.strictEqual(s.S.spent, 100);
  assert.strictEqual(last(s).status, "waiting");
});

test("raising the limit lets it go on at once", async () => {
  const s = setup({ buy: { daily: 1 } });
  s.store.add("leather", 50, { type: "buy" }); await s.run(1);
  assert.strictEqual(last(s).made, 10);
  s.store.setConfig({ buy: { daily: 64 } }); await s.run(1);
  assert.strictEqual(last(s).status, "done", last(s).message);
  assert.strictEqual(s.S.bought.reduce((a, [, n]) => a + n, 0), 50);
});

test("an unclear answer stops buying until Resume, and nothing is bought again", async () => {
  const s = setup();
  s.S.money = 5000; s.S.buyFn = () => ({ got: 0, spent: 0, code: "unclear" });
  s.store.add("leather", 5, { type: "buy" }); await s.run(1);
  assert.strictEqual(last(s).status, "failed"); assert.match(last(s).message, /isn't clear/);
  s.S.buyFn = () => { throw new Error("bought again"); };
  const o = s.store.add("book", 1); await s.run(3);
  assert.match(s.store.order(o.id).message, /buying is stopped/);
  s.worker.buying.resume(); assert.strictEqual(s.worker.buying.whyNot("leather"), null);
});

test("the inventory decides: an answer that claims more than arrived stops it", async () => {
  const s = setup({ money: 5000 });
  s.S.buyFn = (n, c) => { s.give(n, 2); s.S.spent += c * 10; return { got: c, spent: c * 10 }; };
  s.store.add("leather", 5, { type: "buy" }); await s.run(1);
  assert.strictEqual(last(s).status, "failed"); assert.strictEqual(last(s).made, 2);
  assert.strictEqual(s.inDump("leather"), 2);
});

test("a restart in the middle of a purchase: what arrived counts; paid without goods stops it", async () => {
  for (const arrives of [true, false]) {
    const s = setup({ money: 5000 });
    s.S.buyFn = n => { s.S.spent += 50; s.S.gone = true; throw new Error("the connection dropped"); };
    const o = s.store.add("leather", 5, { type: "buy" }); await s.run(1);
    s.db.prepare("UPDATE crafting_orders SET status='running' WHERE id=?").run(o.id);
    const r = setup({ db: s.db, money: 4950 }); r.S.spent = 50;
    r.S.buyFn = () => { throw new Error("bought again"); };
    if (arrives) r.give("leather", 5);
    await r.run(1);
    assert.strictEqual(last(r).status, arrives ? "done" : "failed", last(r).message);
    if (!arrives) assert.match(last(r).message, /may have been paid/);
  }
});

test("a dearer price is read again; it gives up after a few tries", async () => {
  const s = setup({ money: 5000 });
  let n = 0; const real = s.S.buyFn;
  s.S.buyFn = (item, c, o) => { if (!n++) return { got: 0, spent: 0, code: "price-changed" }; s.give(item, c); s.S.spent += c * 10; return { got: c, spent: c * 10 }; };
  s.store.add("leather", 5, { type: "buy" }); await s.run(1);
  assert.strictEqual(last(s).status, "done", last(s).message); assert.strictEqual(s.S.looks, 2);
  s.S.buyFn = () => ({ got: 0, spent: 0, code: "price-changed" });
  s.store.add("leather", 5, { type: "buy" }); await s.run(1);
  assert.strictEqual(last(s).status, "failed");
});

test("whole lots: 3 wanted, 16 at a time", async () => {
  const s = setup({ lot: 16 });
  s.store.add("leather", 3, { type: "buy" }); await s.run(1);
  assert.strictEqual(last(s).status, "done", last(s).message);
  assert.deepStrictEqual(s.S.bought, [["leather", 16]]); assert.strictEqual(s.S.sold, 2);
});

test("a balance shown in whole coins that looks like just enough: one more block is sold", async () => {
  const s = setup({ goods: { leather: 10.1 }, money: 50.4 });   // shown as 51, and 5 cost 50.50
  const real = s.shop.balance; s.shop.balance = async id => Math.ceil(await real(id));
  const o = s.store.add("leather", 5, { type: "buy" });
  await s.run(3);
  assert.strictEqual(s.store.order(o.id).status, "done", s.store.order(o.id).message);
  assert.deepStrictEqual(s.S.bought, [["leather", 5]]);
  assert.strictEqual(s.S.sold, 1);
});

test("a balance the bot can't read: what the sale brought is what it spends", async () => {
  const s = setup(); s.S.hideMoney = true;
  s.store.add("leather", 25, { type: "buy" }); await s.run(1);
  assert.strictEqual(last(s).status, "done", last(s).message); assert.strictEqual(s.S.sold, 3);
});

test("a sale that brings no money ends, it doesn't go on selling", async () => {
  const s = setup(); s.S.sellFn = (n, c) => { let g = 0; for (let i = 9; i <= 44 && g < c; i++) if (s.bot.inventory.slots[i]?.name === n) { const k = Math.min(c - g, s.bot.inventory.slots[i].count); s.bot.inventory.slots[i].count -= k; g += k; if (!s.bot.inventory.slots[i].count) s.bot.inventory.slots[i] = null; } s.S.sold += g; return { sold: g, earned: null }; };
  s.store.add("leather", 10, { type: "buy" }); await s.run(1);
  assert.strictEqual(last(s).status, "failed"); assert.ok(s.S.sold <= 6, String(s.S.sold));
});

test("the shop doesn't sell it: clear message, no sale, and it isn't asked for over and over", async () => {
  const s = setup({ goods: {}, extra: { paper: 9 } });
  const o = s.store.add("book", 1); await s.run(4);
  assert.strictEqual(s.store.order(o.id).status, "failed"); assert.match(s.store.order(o.id).message, /doesn't sell Leather/);
  assert.strictEqual(s.S.sold, 0); assert.strictEqual(s.S.looks, 1);
});

test("what bots can get is never bought, unless it's on the list", () => {
  const s = setup({ goods: { leather: 10, cobblestone: 1, iron_ingot: 1, chest: 1, cooked_beef: 5, nether_star: 900 } });
  for (const n of ["cobblestone", "iron_ingot", "chest", "cooked_beef", "nether_star", "leather"]) s.S.known[n] = { sells: true, buyEach: 1, lot: 1, at: s.S.t };
  const r = n => s.ctl.routeFor(n);
  assert.deepStrictEqual(["cobblestone", "iron_ingot", "chest", "cooked_beef", "nether_star", "leather", "diamond_block"].map(r), ["gather", "smelt", null, "buy", "buy", "buy", null]);
  s.store.setConfig({ buy: { always: "Cobblestone, iron ingot", never: ["nether_star"] } });
  assert.deepStrictEqual(["cobblestone", "iron_ingot", "nether_star"].map(r), ["buy", "buy", null]);
});

test("things only made or rare blocks drop are bought once the shop is known to have them", () => {
  const s = setup();
  s.shared.gathering.canGather = n => [...GATHER, "string", "slime_block"].includes(n);
  assert.strictEqual(s.ctl.routeFor("string"), "gather");
  assert.strictEqual(s.ctl.routeFor("slime_ball"), "buy", "not from slime blocks nobody has");
  s.S.known.string = { sells: true, buyEach: 2, lot: 1, at: s.S.t };
  assert.strictEqual(s.ctl.routeFor("string"), "buy");
});

test("switching a rule off stops what it was having bought", async () => {
  const s = setup({ buy: { daily: 1 } });
  const r = s.store.addRule({ type: "keep", output: "leather", target: 40 });
  s.worker.checkRulesNow(); await s.run(2);
  assert.strictEqual(last(s).status, "waiting");
  s.worker.dropRuleBuys(r.id);
  assert.strictEqual(last(s).status, "cancelled");
});

test("the cheaper way: books are bought ready made only when that costs less than the leather", () => {
  const s = setup();
  const know = (n, e) => { s.S.known[n] = { sells: true, buyEach: e, lot: 1, at: s.S.t }; };
  know("leather", 10); know("book", 30); assert.strictEqual(s.worker.buying.itself(reg, "book"), false);
  know("book", 8); assert.strictEqual(s.worker.buying.itself(reg, "book"), true);
});

test("a keep-in-stock rule has its leather bought once, then crafts; a craft-all rule buys nothing", async () => {
  const s = setup({ extra: { paper: 300 } });
  s.store.addRule({ type: "all", output: "book" });
  await s.run(3); assert.strictEqual(s.S.bought.length, 0);
  s.store.addRule({ type: "keep", output: "book", target: 20 });
  s.worker.checkRulesNow(); await s.run(3);
  for (let i = 0; i < 5; i++) { s.worker.checkRulesNow(); await s.run(1); }
  assert.deepStrictEqual(s.S.bought, [["leather", 20]]);
  s.S.sort(); for (let i = 0; i < 3; i++) { s.worker.checkRulesNow(); await s.run(1); }
  assert.strictEqual(s.inDump("book") + s.stock("book"), 20);
  assert.strictEqual(s.S.bought.length, 1);
});

test("a keep-in-stock rule for leather itself", async () => {
  const s = setup();
  s.store.addRule({ type: "keep", output: "leather", target: 40 });
  s.S.scanned = false;
  for (let i = 0; i < 6; i++) { s.worker.checkRulesNow(); await s.run(1); }
  assert.deepStrictEqual(s.S.bought, [["leather", 40]]);
});

test("cancelling the order that needed it stops the purchase", async () => {
  const s = setup({ buy: { daily: 1 }, extra: { paper: 90 } });
  const o = s.store.add("book", 50); await s.run(3);
  s.store.update(o.id, { status: "cancelled" }); s.ctl.dropBuys(`crafting:${o.id}`);
  assert.strictEqual(s.store.orders().find(x => x.item === "leather").status, "cancelled");
});

test("a /shop that teleports the bot: it goes home and says so", async () => {
  const s = setup(); let trips = 0;
  s.shared.homeDump = { run: async () => { trips++; } };
  s.S.lookFn = () => ({ ok: false, code: "place", why: "/shop is a place here" });
  s.store.add("leather", 5, { type: "buy" }); await s.run(1);
  assert.strictEqual(trips, 1); assert.match(last(s).message, /is a place here/);
});
