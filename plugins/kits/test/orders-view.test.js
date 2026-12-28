"use strict";
// kits 1.1.34: the read-only order list is parsed once per change of the saved text, can't be
// changed by a caller, and always shows what updateOrder and the others saved.
const test = require("node:test");
const assert = require("node:assert");
const Database = require("better-sqlite3");
const store = require("../src/store");

function fresh() {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)");
  const s = store.create(db, { itemName: n => n, stackSize: () => 64, isGear: () => true });
  s.saveGear({ name: "Sword", item: "netherite_sword", enchants: [{ name: "sharpness", level: 5 }] });
  const g = s.gear()[0];
  return { db, s, g };
}

test("1.1.34: the same frozen copy while nothing changed", () => {
  const { s, g } = fresh();
  const o = s.addOrder({ type: "gear", ref: g.id, count: 2 });
  const a = s.ordersView(), b = s.ordersView();
  assert.strictEqual(a, b, "parsed once");
  assert.equal(a.length, 1); assert.equal(a[0].id, o.id);
  assert.ok(Object.isFrozen(a) && Object.isFrozen(a[0]) && Object.isFrozen(a[0].snapshot));
  assert.throws(() => { a[0].status = "done"; }, TypeError);
  assert.throws(() => { a.push({}); }, TypeError);
  assert.equal(s.orders()[0].status, "queued", "the saved order is untouched");
});

test("1.1.34: shows each change made through the store, and a fresh orders() stays changeable", () => {
  const { s, g } = fresh();
  const o = s.addOrder({ type: "gear", ref: g.id, count: 1 });
  const before = s.ordersView();
  s.updateOrder(o.id, { wip: ["netherite_sword|sharpness:5"] });
  const after = s.ordersView();
  assert.notStrictEqual(after, before);
  assert.deepEqual([...after[0].wip], ["netherite_sword|sharpness:5"]);
  assert.deepEqual(before[0].wip, undefined, "the old copy is left as it was");
  const own = s.orders(); own[0].status = "running";   // orders() still hands out a changeable copy
  assert.equal(s.ordersView()[0].status, "queued");
  s.removeOrder(o.id);
  assert.equal(s.ordersView().length, 0);
});

test("1.1.34: a broken or missing saved list reads as no orders", () => {
  const { db, s } = fresh();
  assert.deepEqual([...s.ordersView()], []);
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('kits_orders','{not json')").run();
  assert.deepEqual([...s.ordersView()], []);
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('kits_orders','{\"a\":1}')").run();
  assert.deepEqual([...s.ordersView()], []);
});

test("1.1.34: the saved text is read once per turn; a save in the same turn shows at once", async () => {
  const { db, s, g } = fresh();
  const o = s.addOrder({ type: "gear", ref: g.id, count: 1 });
  let reads = 0;
  const prep = db.prepare.bind(db);
  db.prepare = sql => { const st = prep(sql); if (/kits_orders/.test(sql) || /SELECT value FROM settings/.test(sql)) { const get = st.get.bind(st); st.get = (...a) => { if (a[0] === "kits_orders") reads++; return get(...a); }; } return st; };
  for (let i = 0; i < 50; i++) s.ordersView();
  assert.equal(reads, 1, "one read for 50 questions in one turn");
  s.updateOrder(o.id, { status: "done" });
  assert.equal(s.ordersView()[0].status, "done", "the save shows in the same turn");
  await new Promise(r => setImmediate(r));
  db.prepare = prep;
  db.prepare("UPDATE settings SET value=? WHERE key='kits_orders'").run(JSON.stringify([{ ...s.orders()[0], status: "failed" }]));
  assert.equal(s.ordersView()[0].status, "failed", "a change saved by anyone shows from the next turn on");
});

