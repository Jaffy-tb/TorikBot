// Bots in several threads (core src/threads): each thread looks after its own bots only.
const { test } = require("node:test"); const assert = require("node:assert/strict"); const Database = require("better-sqlite3");
const { createLending } = require("../src/lending"), { create: storeOf } = require("../src/store");
test("a lent bot is given back by the thread that runs it, not by another", async () => {
  let lent = { 1: { jobs: ["farming"] }, 2: { jobs: ["farming"] } }; const resumed = [];
  const shared = { jobs: { farming: { has: () => true, pause: async () => {}, resume: id => resumed.push(id) } } }, store = { lent: () => lent, setLent: (id, v) => { lent = { ...lent }; if (v) lent[id] = v; else delete lent[id]; } };
  const l = createLending({ store, shared: () => shared, botOf: () => null, building: () => false, begin() {}, away: id => id === 2 }); await l.tick(); await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(resumed, [1]); assert.deepEqual(Object.keys(lent), ["2"]);
});
test("what another thread wrote about builds and bots is read again", () => {
  const db = new Database(":memory:"); db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)"); const hooks = {}; db.onOtherWrite = (k, fn) => { hooks[k] = fn; };
  const s = storeOf(db); assert.deepEqual([s.builds().length, Object.keys(s.bots()).length], [0, 0]); assert.deepEqual(Object.keys(hooks).sort(), ["building_bots", "building_builds", "building_lent"]);
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run("building_bots", JSON.stringify({ 7: 1 })); assert.equal(Object.keys(s.bots()).length, 0); hooks.building_bots(); assert.deepEqual(Object.keys(s.bots()), ["7"]); db.close();
});
