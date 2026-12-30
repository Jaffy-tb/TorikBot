// The page's calls for buying, over real HTTP with the plugin itself.
const test = require("node:test"), assert = require("node:assert"), Database = require("better-sqlite3"), express = require("express");
test("settings, orders for things only the shop has, and what the page shows", async () => {
  const db = new Database(":memory:"); db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT); CREATE TABLE tasks (id INTEGER PRIMARY KEY, status TEXT)");
  const no = () => {}, no2 = async () => ({});
  const sold = { flint: { sells: true, buyEach: 1, lot: 1, at: Date.now() }, leather: { sells: true, buyEach: 10, lot: 1, at: Date.now() }, nether_star: { sells: false } };
  globalThis.TorikBotShared = { storage: { version: 3, deliver() {}, stock: () => 0, totals: () => 0, bringToChests: () => [] }, shop: { version: 1, price: n => sold[n] || null, look: no2, balance: no2, buy: no2, sell: no2, spentToday: () => 0 }, trading: { items: () => ["flint"] } };
  const app = express(), router = express.Router(); app.use(express.json()); app.use(router);
  require("../index").init({ db, log: no, lib: {}, http: router, bot: { goals: {} }, schedule: { every: no }, status: { add: no }, commands: { register: no }, ui: { addPage: no }, tasks: { register: no, addGate: no }, events: { on: no }, bots: { list: () => [{ id: 1, name: "Crafter" }], get: () => null, notify: no, onConnect: no, storageBotId: () => 9 } });
  const srv = app.listen(0, "127.0.0.1"); await new Promise(r => srv.once("listening", r));
  const call = async (method, path, body) => { const r = await fetch(`http://127.0.0.1:${srv.address().port}/crafting${path}`, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
  try {
    assert.equal((await call("GET", "")).config.buy.enabled, false);
    await call("PUT", "/config", { botId: 1 });
    // Without buying, leather is an order for the crafting table (from rabbit hide), as before.
    assert.equal((await call("POST", "/orders", { items: [{ name: "Leather", count: 3 }] })).orders[0].rule, null);
    const off = await call("POST", "/orders", { items: [{ name: "Saddle", count: 1 }] });
    if (off.status === 400) assert.match(off.error, /buying from the shop is off/);
    const c = await call("PUT", "/config", { buy: { enabled: true, keep: 500, daily: 32, always: "minecraft:string, Feather", never: "elytra" } });
    assert.deepEqual(c.config.buy, { enabled: true, sell: "diamond_block", keep: 500, daily: 32, always: ["string", "feather"], never: ["elytra"] });
    assert.equal((await call("PUT", "/config", { buy: { daily: -1 } })).status, 400);
    const o = await call("POST", "/orders", { items: [{ name: "Leather", count: 3 }] });
    assert.deepEqual(JSON.parse(o.orders[0].rule), { type: "buy" });
    const star = await call("POST", "/orders", { items: [{ name: "Nether Star", count: 1 }] });
    assert.equal(star.status, 400); assert.match(star.error, /the shop doesn't sell it/);
    assert.equal((await call("POST", "/rules", { type: "keep", output: "leather", target: 64 })).status, 200);
    const v = await call("GET", "");
    assert.equal(v.buying.enabled, true); assert.equal(v.buying.shop, true); assert.equal(v.orders.filter(x => x.buy).length, 1);
    assert.equal(globalThis.TorikBotShared.crafting.wants("leather", null), true);
    assert.equal(typeof globalThis.TorikBotShared.crafting.orderStatus, "function");
    assert.equal((await call("POST", "/buying/resume")).status, 200);
    // Flint is sold to villagers: not bought by hand, nor for the trading bots, but for another plugin.
    assert.deepEqual(v.buying.notFor, ["flint"]);
    const flint = await call("POST", "/orders", { items: [{ name: "Flint", count: 3 }] }); assert.equal(flint.status, 400); assert.match(flint.error, /for trading with villagers/);
    const cr = globalThis.TorikBotShared.crafting;
    assert.throws(() => cr.request("flint", 5, { requester: "trading flint", purpose: "trade" }));
    assert.deepEqual(JSON.parse(cr.request("flint", 5, { requester: "building" }).rule), { type: "buy" });
    assert.equal(cr.purposeOf("flint"), "trade"); assert.equal(cr.purposeOf("book"), "book"); assert.equal(cr.wants("flint", null), false); assert.equal(cr.wants("flint", null, "building"), true);
  } finally { srv.close(); }
});
