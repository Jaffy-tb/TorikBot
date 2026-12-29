// preview(), for a base build: what making things would take, without ordering anything.
const test = require("node:test"), assert = require("node:assert"), Database = require("better-sqlite3");
test("preview tells what making items takes and orders nothing", () => {
  const db = new Database(":memory:"); db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)");
  const have = { book: 10, oak_planks: 40 }; globalThis.TorikBotShared = { storage: { version: 1, deliver() {}, stock: n => have[n] || 0 } }; const no = () => {};
  require("../index").init({ db, log: no, lib: {}, http: { get: no, post: no, put: no, delete: no }, bot: { goals: {} }, schedule: { every: no }, status: { add: no }, commands: { register: no }, ui: { addPage: no }, tasks: { register: no, addGate: no }, events: { on: no }, bots: { list: () => [], get: () => null, notify: no, onConnect: no, storageBotId: () => null } });
  const c = globalThis.TorikBotShared.crafting, p = c.preview([{ name: "bookshelf", count: 5 }, { name: "bedrock", count: 1 }], { oak_planks: 30 });
  assert.deepEqual(p.made, ["bookshelf"]); assert.equal(p.take.book, 10); assert.equal(p.missing.leather, 5, "15 books needed, 10 there"); assert.ok(p.take.oak_planks <= 10, "30 are for the build itself");
  assert.equal(db.prepare("SELECT count(*) n FROM crafting_orders").get().n, 0);
});
