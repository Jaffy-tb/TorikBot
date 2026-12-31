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
function setup({ blocks = 2000, boxed = 0, goods = { leather: 10 }, trades = [], pays = 100, money = 0, lot = 1, buy = {}, inv = {}, extra = {}, db: old = null } = {}) {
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
  const shared = globalThis.TorikBotShared = { storage, shop, trading: { items: () => trades }, jobs: { crafting: { label: "Crafting", kind: "on-demand", has: id => id === 1 } },
    gathering: { canGather: n => [...GATHER, "pumpkin"].includes(n), collect: async () => ({ ok: true }) }, smelting: { inputFor: n => ({ iron_ingot: "raw_iron", cooked_beef: "beef" })[n] || null } };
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
const total = s => s.S.bought.reduce((a, [, n]) => a + n, 0);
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
  assert.deepStrictEqual(s.S.bought, [["leather", 1], ["leather", 24]], "one first, to see what a click does");
  assert.strictEqual(s.S.sold, 3);
  assert.strictEqual(s.stock("diamond_block"), 1997);
  s.S.sort();
  await s.run(3);
  assert.strictEqual(s.store.order(o.id).status, "done", s.store.order(o.id).message);
  assert.strictEqual(s.inDump("book") + s.stock("book"), 25);
  assert.strictEqual(s.heldOf("diamond_pickaxe"), 1); assert.strictEqual(s.heldOf("bread"), 9);
  assert.strictEqual(total(s), 25);
});

test("what the storage bot hasn't sorted yet isn't bought twice", async () => {
  const s = setup({ extra: { paper: 90 } });
  const o = s.store.add("book", 10);
  s.S.scanned = false;   // the Drop-Off chest wasn't looked into yet
  await s.run(12);
  assert.strictEqual(total(s), 10);
  assert.strictEqual(s.store.order(o.id).status, "waiting");
  s.S.t += 5 * 60000; await s.run(3);
  assert.strictEqual(total(s), 10);
  s.S.sort(); await s.run(3);
  assert.strictEqual(s.store.order(o.id).status, "done", s.store.order(o.id).message);
});

test("what already lies in the Drop-Off chest is taken off the purchase", async () => {
  const s = setup({ extra: { paper: 90 } });
  s.give("leather", 6);   // the bot empties its bag into the Drop-Off chest first
  s.store.add("leather", 1, { type: "buy" }); await s.run(1);
  const n = s.inDump("leather");
  const before = total(s); s.store.add("book", 20); await s.run(3);
  assert.strictEqual(total(s) - before, 20 - n);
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
  assert.strictEqual(b.S.unpacks.reduce((x, y) => x + y, 0), 2, "the loose one is sold first");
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
  const s = setup({ money: 100000, buy: { daily: 8 } });   // 800; a full stack costs 640
  s.store.add("leather", 100, { type: "buy" }); await s.run(1);
  assert.strictEqual(s.S.spent, 800); assert.strictEqual(s.S.sold, 0);
  assert.strictEqual(last(s).status, "waiting"); assert.match(last(s).message, /limit is reached/);
});

// The first real shop: "Buy price: X (left-click to buy)", and one click brought a stack of 64.
const oneClickIs64 = s => { s.S.buyFn = (n, c) => { s.S.clicks = (s.S.clicks || 0) + 1; s.give(n, 64); s.S.money -= 640; s.S.spent += 640; s.S.bought.push([n, 64]); return { got: 64, spent: 640 }; }; };
test("a click that could bring a full stack isn't made when that doesn't fit the limit", async () => {
  const s = setup({ money: 100000, buy: { daily: 2 } }); oneClickIs64(s);
  const o = s.store.add("leather", 1, { type: "buy" }); await s.run(2);
  assert.strictEqual(s.S.clicks, undefined); assert.strictEqual(s.S.sold, 0);
  assert.strictEqual(s.store.order(o.id).status, "waiting"); assert.match(s.store.order(o.id).message, /one click may buy 64 Leather, for up to 640.*at least 7/);
  s.store.setConfig({ buy: { daily: 7 } }); await s.run(1);
  assert.strictEqual(s.S.clicks, 1);
});
test("half a limit left: the worst case waits until tomorrow", async () => {
  const s = setup({ money: 100000, buy: { daily: 8 } }); s.S.spent = 300;
  s.store.add("leather", 1, { type: "buy" }); await s.run(1);
  assert.strictEqual(total(s), 0); assert.match(last(s).message, /Only 500 of today's 800 is left.*tomorrow/);
});
test("64 came instead of 1: the order says so, and buying stops until Resume", async () => {
  const s = setup({ money: 100000, extra: { paper: 90 } }); oneClickIs64(s);
  const o = s.store.add("leather", 1, { type: "buy" }); await s.run(1);
  const d = s.store.order(o.id);
  assert.strictEqual(d.status, "done", d.message); assert.strictEqual(d.made, 64); assert.match(d.message, /Bought 64 Leather for 640; 1 was ordered.*Buying is stopped/);
  assert.strictEqual(s.inDump("leather"), 64);
  const v = s.worker.buying.view(); assert.match(v.stopped, /1 Leather for 10 were asked for, but 64 came for 640/); assert.strictEqual(v.spentToday, 640);
  s.store.add("leather", 100, { type: "buy" }); await s.run(3);
  assert.strictEqual(s.S.clicks, 1); assert.match(last(s).message, /buying is stopped/);
  // More was wanted than came: still no second click.
  const t = setup({ money: 100000 }); oneClickIs64(t); t.store.add("leather", 100, { type: "buy" }); await t.run(2);
  assert.strictEqual(t.S.clicks, 1); assert.strictEqual(last(t).status, "failed"); assert.strictEqual(last(t).made, 64); assert.strictEqual(t.inDump("leather"), 64);
});
test("an answer that hides the surprise: the bag and the balance tell", async () => {
  const s = setup({ money: 100000 });
  s.S.buyFn = n => { s.give(n, 64); s.S.money -= 640; return { got: 1, spent: 10 }; };
  s.store.add("leather", 1, { type: "buy" }); await s.run(1);
  assert.match(last(s).message, /Bought 64 Leather for 640/); assert.strictEqual(s.worker.buying.view().spentToday, 640); assert.ok(s.worker.buying.view().stopped);
  // Only the money: 1 came, 640 went.
  const t = setup({ money: 100000 }); t.S.buyFn = n => { t.give(n, 1); t.S.money -= 640; return { got: 1, spent: 10 }; };
  t.store.add("leather", 1, { type: "buy" }); await t.run(1);
  assert.match(t.worker.buying.view().stopped, /but 1 came for 640/); assert.strictEqual(t.worker.buying.view().spentToday, 640);
});
test("the connection drops right after a click that brought 64: all of it counts", async () => {
  const s = setup({ money: 100000 });
  s.S.buyFn = () => { s.S.gone = true; throw new Error("the connection dropped"); };
  const o = s.store.add("leather", 1, { type: "buy" }); await s.run(1);
  s.db.prepare("UPDATE crafting_orders SET status='running' WHERE id=?").run(o.id);
  const r = setup({ db: s.db, money: 99360 }); r.S.buyFn = () => { throw new Error("bought again"); }; r.give("leather", 64);
  await r.run(1);
  assert.strictEqual(last(r).status, "done", last(r).message); assert.strictEqual(last(r).made, 64);
  assert.strictEqual(r.worker.buying.view().spentToday, 640); assert.ok(r.worker.buying.view().stopped);
});
test("a shop known to sell 64 a click (Shop 1.0.6): bought knowingly, no surprise", async () => {
  const s = setup({ money: 100000, lot: 64 }); const real = s.shop.price; let most = null;
  s.shop.price = n => real(n) && { ...real(n), most: 64, proven: { buy: true } };
  const buy = s.shop.buy; s.shop.buy = (id, n, c, o) => { most = o.mostCost; return buy(id, n, c, o); };
  s.store.add("leather", 1, { type: "buy" }); await s.run(1);
  assert.strictEqual(last(s).status, "done", last(s).message); assert.strictEqual(last(s).made, 64); assert.strictEqual(s.worker.buying.view().stopped, null); assert.strictEqual(most, 6400);
  const t = setup({ money: 100000, lot: 64, buy: { daily: 2 } }); t.store.add("leather", 1, { type: "buy" }); await t.run(1);
  assert.strictEqual(total(t), 0); assert.match(last(t).message, /sells 64 Leather at once, for up to 640.*at least 7/);
});
test("the Shop plugin's own stop holds here too", async () => {
  const s = setup({ money: 1000 }); s.shop.stopped = id => id === 1 ? "64 came instead of 1" : null;
  s.store.add("leather", 1, { type: "buy" }); await s.run(1);
  assert.strictEqual(total(s), 0); assert.match(last(s).message, /stopped on the Shop page: 64 came/);
});
test("a sale that brings far less than expected stops it", async () => {
  const s = setup(); const real = s.shop.sell; s.shop.sell = async (...a) => { const x = await real(...a); return { ...x, earned: x.earned / 10 }; };
  s.store.add("leather", 25, { type: "buy" }); await s.run(1);
  assert.strictEqual(last(s).status, "failed"); assert.strictEqual(s.S.sold, 1); assert.match(s.worker.buying.view().stopped, /brought only 10/);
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
  assert.strictEqual(last(s).made, 16); assert.match(last(s).message, /Bought 16 Leather for 160 .*3 were ordered/); assert.strictEqual(s.worker.buying.view().stopped, null);
});

test("a balance shown in whole coins that looks like just enough: one more block is sold", async () => {
  const s = setup({ goods: { leather: 10.1 }, money: 50.4 });   // shown as 51, and 5 cost 50.50
  const real = s.shop.balance; s.shop.balance = async id => Math.ceil(await real(id));
  const o = s.store.add("leather", 5, { type: "buy" });
  await s.run(3);
  assert.strictEqual(s.store.order(o.id).status, "done", s.store.order(o.id).message);
  assert.strictEqual(total(s), 5);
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
  assert.strictEqual(total(s), 20);
  s.S.sort(); for (let i = 0; i < 3; i++) { s.worker.checkRulesNow(); await s.run(1); }
  assert.strictEqual(s.inDump("book") + s.stock("book"), 20);
  assert.strictEqual(total(s), 20);
});

test("a keep-in-stock rule for leather itself", async () => {
  const s = setup();
  s.store.addRule({ type: "keep", output: "leather", target: 40 });
  s.S.scanned = false;
  for (let i = 0; i < 6; i++) { s.worker.checkRulesNow(); await s.run(1); }
  assert.strictEqual(total(s), 40);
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

// ---- 1.9.0: what is sold to villagers is never bought; the same item for something else is.
const know = (s, goods) => { for (const [n, e] of Object.entries(goods)) s.S.known[n] = { sells: true, buyEach: e, lot: 1, at: s.S.t }; };
const kinds = s => s.ctl.view().requests.map(r => `${r.kind} ${r.item}`);
const sum = (s, n) => s.S.bought.filter(b => b[0] === n).reduce((a, [, c]) => a + c, 0);

test("for trading with villagers nothing is bought, neither the item nor what it's made of", async () => {
  for (const [requester, purpose] of [["trading books (librarian)", "trade"], ["trading books (librarian)", null]]) {   // null: an older Trading plugin
    const s = setup({ money: 1000, goods: { leather: 10, sugar_cane: 1, book: 5 }, trades: ["book"], buy: { always: ["leather", "book"] } }); know(s, { leather: 10, sugar_cane: 1, book: 5 });
    const o = s.store.add("book", 3, null, requester, purpose); await s.run(4);
    assert.strictEqual(s.S.spent, 0); assert.strictEqual(s.store.order(o.id).status, "failed"); assert.match(s.store.order(o.id).message, /for trading with villagers/);
    assert.ok(!kinds(s).some(k => /^buy/.test(k)), kinds(s).join());
  }
});
test("a traded item nobody gave a purpose, by hand or as a rule, counts as trading", async () => {
  const s = setup({ money: 1000, trades: ["leather"], extra: { paper: 90 } });
  assert.strictEqual(s.worker.buying.itself(reg, "leather"), false);
  s.store.addRule({ type: "keep", output: "leather", target: 40 });
  for (let i = 0; i < 3; i++) { s.worker.checkRulesNow(); await s.run(1); }
  assert.strictEqual(s.S.spent, 0);
  const b = s.store.add("leather", 5, { type: "buy" }); await s.run(1);   // queued before the trade was set up
  assert.strictEqual(s.S.spent, 0); assert.match(s.store.order(b.id).message, /for trading/);
  // The same item for something else: as much as that needs.
  s.store.removeRule(s.store.rules()[0].id); s.store.add("book", 7); await s.run(4);
  assert.strictEqual(sum(s, "leather"), 7);
});
test("books for librarians and books to sell at the same time: only the first are bought for, and the second don't use that up", async () => {
  const s = setup({ money: 1000, trades: ["book"], extra: { paper: 300 } }); know(s, { leather: 10 });
  const own = s.store.add("book", 6, null, "librarian"), sell = s.store.add("book", 50, null, "trading books", "trade");
  await s.run(4);
  assert.strictEqual(sum(s, "leather"), 6);
  s.S.sort();   // six leather in storage now
  const again = s.store.add("book", 6, null, "trading books 2", "trade"); await s.run(4);
  assert.strictEqual(s.store.order(own.id).status, "done", s.store.order(own.id).message);
  for (const o of [sell, again]) { assert.strictEqual(s.store.order(o.id).status, "failed"); assert.strictEqual(s.store.order(o.id).made, 0); }
  assert.strictEqual(s.shared.crafting && s.worker.purpose.heldBack("book"), 6, "the trading bot leaves these");
  assert.strictEqual(sum(s, "leather"), 6);
  s.S.t += 25 * 3600000; assert.strictEqual(s.worker.purpose.heldBack("book"), 0, "for a day");
});
test("for books sugar cane is bought too, for other things bots gather it", async () => {
  const s = setup({ money: 1000, goods: { leather: 10, sugar_cane: 1 } }); know(s, { leather: 10, sugar_cane: 1 });
  s.store.add("book", 10, null, "librarian"); await s.run(6);
  assert.deepStrictEqual([sum(s, "leather"), sum(s, "sugar_cane")], [10, 30]);
  const t = setup({ money: 1000, goods: { sugar_cane: 1 } }); know(t, { sugar_cane: 1 });
  t.store.add("paper", 30); await t.run(2);
  assert.deepStrictEqual(kinds(t), ["gather sugar_cane"]); assert.strictEqual(t.S.spent, 0);
});
test("pumpkins are bought for the seeds of a farm, in that amount, but not to trade", async () => {
  const s = setup({ money: 1000, goods: { pumpkin: 4 }, trades: ["pumpkin"] }); know(s, { pumpkin: 4 });
  s.store.add("pumpkin_seeds", 18, null, "building"); await s.run(4);
  assert.strictEqual(sum(s, "pumpkin"), 5);   // 4 seeds each
  assert.strictEqual(s.ctl.routeFor("pumpkin", "trade"), "gather"); assert.strictEqual(s.ctl.routeFor("pumpkin", "pumpkin_seeds"), "buy"); assert.strictEqual(s.ctl.routeFor("pumpkin", "building"), "gather");
});
test("leather is made from rabbit hide when that costs less, also when leather is on the always list", async () => {
  for (const [hide, want] of [[1, ["rabbit_hide", 20]], [5, ["leather", 5]]]) for (const always of [[], ["leather"]]) {
    const s = setup({ money: 1000, goods: { leather: 10, rabbit_hide: hide }, buy: { always }, extra: { paper: 90 } }); know(s, { leather: 10, rabbit_hide: hide });
    const o = s.store.add("book", 5, null, "librarian"); await s.run(4); s.S.sort(); await s.run(4);
    assert.strictEqual(total(s), want[1]); assert.strictEqual(sum(s, want[0]), want[1]); assert.strictEqual(s.store.order(o.id).status, "done", s.store.order(o.id).message);
  }
});
test("what is smelted for trading doesn't have its input bought either", () => {
  const s = setup({ goods: { beef: 5 } }); know(s, { beef: 5 }); s.shared.smelting.order = () => ({ id: 1 });
  const a = s.ctl.request({ kind: "smelt", item: "cooked_beef", count: 5, from: "x", ref: "x", purpose: "trade" }).request, b = s.ctl.request({ kind: "smelt", item: "cooked_beef", count: 5, from: "y", ref: "y", purpose: "y" }).request;
  assert.notStrictEqual(a.id, b.id);
  assert.strictEqual(s.ctl.need({ kind: "input", item: "beef", count: 5, ref: `controller:${a.id}` }).ok, false);
  assert.strictEqual(s.ctl.need({ kind: "input", item: "beef", count: 5, ref: `controller:${b.id}` }).request.kind, "buy");
});

// A shop that raises the price with every piece it sells, like the real one did.
function rising(s, item, start, by) {
  let each = start; know(s, { [item]: start });
  s.S.buyFn = (n, c, o) => {
    if (n !== item) throw new Error(`bought ${n}`);
    let got = 0, spent = 0; while (got < c && spent + each <= o.maxCost) { spent += each; got++; each += by; }
    s.S.money -= spent; s.S.spent += spent; s.give(n, got); s.S.bought.push([n, got]); if (got) s.S.known[n] = { ...s.S.known[n], buyEach: spent / got };
    return got < c ? { got, spent, code: got ? "over-cost" : "price-changed" } : { got, spent };
  };
  return () => each;
}
test("a price that rises a little while buying is followed", async () => {
  const s = setup({ money: 5000, goods: { rabbit_hide: 2.5 } }); const now = rising(s, "rabbit_hide", 2.5, 0.0055);
  s.store.add("rabbit_hide", 71, { type: "buy" }); await s.run(1);
  assert.strictEqual(last(s).status, "done", last(s).message); assert.strictEqual(last(s).made, 71); assert.ok(now() > 2.85);
  const flat = setup({ money: 5000, goods: { rabbit_hide: 1 } }); know(flat, { rabbit_hide: 1 }); flat.store.add("rabbit_hide", 500, { type: "buy" }); await flat.run(1);
  assert.deepStrictEqual(flat.S.bought.map(b => b[1]), [1, 64, 128, 256, 51], "more at once while the price stays the same");
  assert.strictEqual(s.worker.buying.view().stopped, null);
});
test("a rising price never takes it past the day's limit, and a price that runs away ends the purchase", async () => {
  const s = setup({ money: 5000, goods: { rabbit_hide: 2.5 }, buy: { daily: 2 } }); rising(s, "rabbit_hide", 2.5, 0.0055);   // a day: 200
  s.store.add("rabbit_hide", 100, { type: "buy" }); await s.run(3);
  assert.ok(s.S.spent <= 200 && s.S.spent > 180, String(s.S.spent)); assert.strictEqual(last(s).status, "waiting", last(s).message);
  const d = setup({ money: 5000, goods: { rabbit_hide: 2.5 } }); rising(d, "rabbit_hide", 2.5, 0.05);
  d.store.add("rabbit_hide", 200, { type: "buy" }); await d.run(1);
  assert.strictEqual(last(d).status, "failed"); assert.ok(last(d).made > 10); assert.ok(d.S.spent <= 65 * 2.5 * 1.25 + 0.01, `one stack's worth at most: ${d.S.spent}`); assert.match(last(d).message, /went up from 2.5 to/); assert.strictEqual(d.worker.buying.view().stopped, null);
});
test("too few hides: the books they are enough for are made, and the rest is asked for again later", async () => {
  const s = setup({ money: 5000, goods: { rabbit_hide: 1, leather: 20 }, extra: { paper: 300 } }); know(s, { rabbit_hide: 1, leather: 20 });
  let left = 70;
  s.S.buyFn = (n, c) => { const got = Math.min(c, left); left -= got; s.S.money -= got; s.S.spent += got; s.give(n, got); s.S.bought.push([n, got]); return got < c ? { got, spent: got, code: got ? "over-cost" : "price-changed", why: "too dear" } : { got, spent: got }; };
  const o = s.store.add("book", 20, null, "librarian"); await s.run(4);   // 80 hides
  assert.strictEqual(s.store.order(o.id).status, "waiting", s.store.order(o.id).message); assert.match(s.store.order(o.id).message, /Got part of it/);
  s.S.sort(); await s.run(3);
  assert.strictEqual(s.inDump("book"), 17, s.store.order(o.id).message); assert.strictEqual(s.store.order(o.id).made, 17);
  assert.strictEqual(s.store.order(o.id).status, "waiting", s.store.order(o.id).message);
  s.S.sort(); left = 1000; s.S.t += 61 * 60000; await s.run(5); s.S.sort(); await s.run(5);
  assert.strictEqual(s.store.order(o.id).status, "done", s.store.order(o.id).message);
  assert.strictEqual(s.inDump("book") + s.stock("book"), 20); assert.strictEqual(sum(s, "rabbit_hide"), 80, "nothing bought twice");
});
test("nothing at all could be bought: the order fails and says why", async () => {
  const s = setup({ money: 5000, goods: { leather: 10 }, extra: { paper: 90 } }); s.S.buyFn = () => ({ got: 0, spent: 0, code: "price-changed", why: "too dear" });
  const o = s.store.add("book", 5); await s.run(4);
  assert.strictEqual(s.store.order(o.id).status, "failed"); assert.match(s.store.order(o.id).message, /too dear/);
});
