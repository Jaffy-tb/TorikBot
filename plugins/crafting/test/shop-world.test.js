// The whole way with a real bot on the small test server: real chests, a crafting table, the Shop
// plugin's own service against its made-up shops, the real controller and queue. Needs the Shop and
// Base building plugins' test helpers beside this plugin.
const test = require("node:test"), assert = require("node:assert/strict"), path = require("node:path"), fs = require("node:fs");
const root = path.join(__dirname, "../.."), there = ["shop/test/support/shop.js", "building/test/support/world.js", "building/test/support/benches.js", "controller/src/controller.js"].every(f => fs.existsSync(path.join(root, f)));
// The made-up shop where the menu names no amount and one click brings 64 (Shop 1.0.6).
const unsaid = there && /unsaid/.test(fs.readFileSync(path.join(root, "shop/test/support/shop.js"), "utf8"));
const wait = ms => new Promise(r => setTimeout(r, ms));

async function setup(o = {}, { blocks = 1200, extra = {}, buy = {}, bag = {} } = {}) {
  const Database = require("better-sqlite3"), { Vec3 } = require("vec3"), { goals } = require("mineflayer-pathfinder");
  const { createWorld } = require("../../building/test/support/world"), { addBenches } = require("../../building/test/support/benches"), { addShop } = require("../../shop/test/support/shop");
  const w = await createWorld({ size: 5, build: ({ set }) => { set(6, 65, 6, "chest", { facing: "south" }); set(11, 65, 6, "chest", { facing: "south" }); set(8, 65, 11, "crafting_table"); } });
  const { registry } = w, Item = require("prismarine-item")(registry), windows = require("prismarine-windows")(registry); addBenches(w);
  // Chests of 27: the server's own copy.
  const chests = { "6,65,6": Array(27).fill(null), "11,65,6": Array(27).fill(null) }, was = w.hooks; let ids = 101;
  const show = (p, win) => p.c.write("window_items", { windowId: win.id, stateId: 1, items: win.slots.map(i => Item.toNotch(i)), carriedItem: Item.toNotch(win.selectedItem) });
  w.hooks = { ...was,
    open(p, block, at) { const c = chests[at.join(",")]; if (!c) return was.open(p, block, at); const win = windows.createWindow(ids = ids === 120 ? 101 : ids + 1, "minecraft:generic_9x3", "Chest"); p.box = { win, c }; p.c.write("open_window", { windowId: win.id, inventoryType: windows.windows["minecraft:generic_9x3"].type, windowTitle: { type: "string", value: "Chest" } }); load(p); show(p, win); return true; },
    click(p, q) { if (!p.box || q.windowId !== p.box.win.id) return was.click(p, q); const { win, c } = p.box; load(p); if (q.mode !== 5) win.acceptClick({ slot: q.slot, mouseButton: q.mouseButton, mode: q.mode, windowId: win.id, item: win.slots[q.slot] }); for (let i = 0; i < 27; i++) c[i] = win.slots[i] || null; for (let i = 0; i < 36; i++) p.slots[9 + i] = win.slots[27 + i] || null; show(p, win); },
    close(p) { if (!p.box) return was.close(p); const it = p.box.win.selectedItem; p.box = null; if (it) w.give(p.name, it.name, it.count); } };
  const dup = i => i ? new Item(i.type, i.count) : null;
  function load(p) { const { win, c } = p.box; for (let i = 0; i < 27; i++) win.updateSlot(i, dup(c[i])); for (let i = 0; i < 36; i++) win.updateSlot(27 + i, dup(p.slots[9 + i])); }
  const shop = addShop(w, { goods: { Ores: { diamond_block: [500, 100], coal: [8, 2] }, "Mob Drops": { leather: [15, 4], blaze_rod: [40, 10] } }, money: 0, ...o });
  let k = 0; const fill = (n, c) => { while (c > 0 && k < 27) { const m = Math.min(64, c); chests["6,65,6"][k++] = new Item(registry.itemsByName[n].id, m); c -= m; } }; for (const [n, c] of Object.entries(extra)) fill(n, c); fill("diamond_block", blocks);
  const bot = await w.join("Crafter", new Vec3(8.5, 65, 8.5)); for (const [n, c] of Object.entries(bag)) w.give("Crafter", n, c);
  const db = new Database(":memory:"); db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)");
  const count = (c, n) => chests[c].reduce((a, i) => a + (i?.name === n ? i.count : 0), 0), box = { id: 1, detected_name: "store", x: 6, y: 65, z: 6 }, dumpBox = { id: 2, detected_name: "dumpchest", x: 11, y: 65, z: 6 };
  const storage = { version: 3, hasHold: () => false, stock: n => count("6,65,6", n), totals: n => count("6,65,6", n) + count("11,65,6", n), sources: n => count("6,65,6", n) ? [{ chest: box, count: count("6,65,6", n) }] : [], reportContents() {}, bringToChests: () => [], deliver() {}, dropoffChest: () => dumpBox };
  const logs = [], log = (l, t) => { logs.push(`${l} ${t}`); if (process.env.VERBOSE) console.log(l, t); };
  const shared = { storage, shop: require("../../shop/src/service").createService({ mem: require("../../shop/src/memory").create(db), botOf: () => bot, log }), gathering: { canGather: n => ["sugar_cane", "coal"].includes(n), collect() {} }, jobs: { crafting: { label: "Crafting", kind: "on-demand", has: () => true } } };
  const store = require("../src/store").create(db), ctl = require("../../controller/src/controller").createController({ store: require("../../controller/src/store").create(db), shared: () => shared, bots: () => [{ id: 1, name: "Crafter" }], botOf: () => bot, log });
  shared.controller = { version: 1, ...ctl }; store.setConfig({ botId: 1, clickDelayMs: 50, buy: { enabled: true, keep: 1000, ...buy } });
  const worker = require("../src/worker").createWorker({ store, goals, shared: () => shared, botOf: () => bot, botName: () => "Crafter", log, notify: (id, t) => log("say", t) });
  shared.crafting = require("../src/buy-api").create({ store, worker, registry: () => registry, log });
  const sort = () => { for (let i = 0; i < 27; i++) { const it = chests["11,65,6"][i]; if (!it) continue; const at = chests["6,65,6"].findIndex(x => !x); chests["6,65,6"][at] = it; chests["11,65,6"][i] = null; } };
  async function until(done, ms = 100000) { const end = Date.now() + ms; while (!done()) { if (Date.now() > end) throw new Error(`too slow: ${JSON.stringify(store.orders())}\n${logs.slice(-15).join("\n")}`); await ctl.tick(); await worker.tick(); await wait(60); } }
  await wait(400);
  return { w, shop, bot, store, worker, shared, logs, storage, sort, until, inBag: n => bot.inventory.items().reduce((a, i) => a + (i.name === n ? i.count : 0), 0), inDump: n => count("11,65,6", n), stock: n => count("6,65,6", n), async close() { shop.close(); w.close(); await wait(150); } };
}
const cases = [];
const over = s => ["done", "failed", "waiting", "cancelled"].includes(s);
for (const style of ["classic", "amount", "choices"]) cases.push([`${style}: 12 books, from diamond blocks to the finished books`, async () => {
  const s = await setup({ style }, { extra: { paper: 40 }, bag: { bread: 7, iron_pickaxe: 1 } });
  try {
    const o = s.store.add("book", 12);
    await s.until(() => { if (s.inDump("leather")) s.sort(); return over(s.store.order(o.id).status) && s.store.order(o.id).status !== "waiting"; });
    assert.equal(s.store.order(o.id).status, "done", s.store.order(o.id).message);
    assert.equal(s.inDump("book") + s.stock("book"), 12); assert.deepEqual(s.shop.bought, { leather: 12 });
    // 12 x 15 = 180: two blocks, or three when one had to show what the shop pays.
    assert.ok([2, 3].includes(s.shop.sold.diamond_block), JSON.stringify(s.shop.sold)); assert.deepEqual(Object.keys(s.shop.sold), ["diamond_block"]);
    assert.equal(s.storage.totals("diamond_block"), 1200 - s.shop.sold.diamond_block);
    assert.equal(s.inBag("bread"), 7); assert.equal(s.inBag("iron_pickaxe"), 1); assert.deepEqual(s.shop.danger, []);
  } finally { await s.close(); }
}]);
const one = (name, shop, opts, n, check) => cases.push([name, async () => { const s = await setup(shop, opts); try { const o = s.store.add("leather", n, { type: "buy" }); await s.until(() => over(s.store.order(o.id).status)); await check(s, s.store.order(o.id)); } finally { await s.close(); } }]);
one("whole lots of 16", { lotSize: 16 }, {}, 3, (s, o) => { assert.equal(o.status, "done", o.message); assert.equal(s.inDump("leather"), 16); assert.equal(s.shop.sold.diamond_block, 3); });
one("money taken and nothing given: paid once, then it stops", { lose: true }, {}, 5, async (s, o) => { assert.equal(o.status, "failed"); assert.match(o.message, /isn't clear|Resume/); assert.equal(s.shop.paid, 15); const again = s.store.add("book", 1); await s.until(() => s.store.order(again.id).status === "failed"); assert.equal(s.shop.paid, 15); });
one("goods that come late are bought once", { slow: 6000, silent: true }, {}, 1, (s, o) => { assert.equal(o.status, "done", o.message); assert.equal(s.shop.paid, 15); assert.equal(s.inDump("leather"), 1); });
one("much dearer than the menu says: buying stops after the first", { lie: 2 }, {}, 6, (s, o) => { assert.equal(o.status, "failed"); assert.match(o.message, /1 Leather for 15 were asked for, but 1 came for 30/); assert.equal(s.inDump("leather"), 1); assert.equal(s.shop.paid, 30); });
if (unsaid) one("one click brings 64: it counts, and buying stops", { unsaid: true, money: 5000 }, {}, 1, (s, o) => { assert.equal(o.status, "done", o.message); assert.equal(s.inDump("leather"), 64); assert.equal(s.shop.paid, 960); assert.match(o.message, /Bought 64 Leather for 960; 1 was ordered.*stopped/); assert.ok(s.worker.buying.view().stopped); });
if (unsaid) one("one click brings 64, and that doesn't fit the limit: no click", { unsaid: true, money: 5000 }, { buy: { daily: 2 } }, 1, (s, o) => { assert.equal(o.status, "waiting"); assert.match(o.message, /too low a limit/); assert.equal(s.shop.paid, 0); assert.deepEqual(s.shop.sold, {}); });
// Combat takes the bot right after the click that buys, and lets it go again later.
const taken = (name, slow, ms) => cases.push([name, async () => {
  const s = await setup({ unsaid: true, screen: "setter", money: 5000, slow, silent: slow > 15000 }); let seen = 0; const eye = setInterval(() => { if (s.shop.paid > seen) { seen = s.shop.paid; let go; s.bot.torikHold = new Promise(r => { go = r; }); setTimeout(() => { s.bot.torikHold = null; go(); }, ms); } }, 5);
  try { const o = s.store.add("leather", 23, { type: "buy" }); await s.until(() => over(s.store.order(o.id).status)); const r = s.store.order(o.id); assert.equal(r.status, "done", r.message); assert.equal(s.shop.paid, 345); assert.deepEqual(s.shop.bought, { leather: 23 }); assert.equal(s.inDump("leather"), 23); assert.equal(s.worker.buying.view().stopped, null); assert.equal(s.shared.shop.stopped(1), null); assert.equal(s.shared.shop.spentToday("crafting"), 345); } finally { clearInterval(eye); await s.close(); }
}]);
if (unsaid) { taken("Combat takes the bot right after the click: bought once, and counted", 500, 3000); taken("the same, and the goods come very late: it finds out first, and buys once", 18000, 22000); }
one("no /sell hand: sold in the menu", { sellHand: false }, {}, 6, (s, o) => { assert.equal(o.status, "done", o.message); assert.equal(s.shop.sold.diamond_block, 1); });
one("no way to see the balance", { balance: false }, {}, 20, (s, o) => { assert.equal(o.status, "done", o.message); assert.equal(s.shop.sold.diamond_block, 3); });
one("the daily limit", {}, { buy: { daily: 1 } }, 20, (s, o) => { assert.equal(o.status, "waiting"); assert.match(o.message, /limit is reached/); assert.equal(s.shop.sold.diamond_block, 1); assert.equal(s.shop.paid, 90); assert.equal(s.inDump("leather"), 6); });
one("the reserve", {}, { blocks: 1001 }, 20, (s, o) => { assert.equal(o.status, "waiting"); assert.match(o.message, /1000 always stay/); assert.equal(s.storage.totals("diamond_block"), 1000); assert.equal(s.inDump("leather"), 6); });
one("a server without /shop", { style: "none" }, {}, 2, (s, o) => { assert.equal(o.status, "failed"); assert.deepEqual(s.shop.sold, {}); assert.equal(s.storage.totals("diamond_block"), 1200); });
test("buying on the test server", { skip: !there, concurrency: 6, timeout: 200000 }, async t => { const list = cases.filter(([n]) => !process.env.ONLY || n.includes(process.env.ONLY)); await Promise.all(list.map(([name, fn]) => t.test(name, { timeout: 110000 }, fn))); });
