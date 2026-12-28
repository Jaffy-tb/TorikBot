// 0.1.2: the boxes are kept until a settings write (core's counter), the clock read every 256th ask.
const test = require("node:test"), assert = require("node:assert");
const plugin = require("../index");
function boot(withVersion) {
  const { DatabaseSync } = require("node:sqlite"), raw = new DatabaseSync(":memory:"); raw.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)");
  let version = 0, farmReads = 0;
  const db = { prepare: sql => { const st = raw.prepare(sql); return { get: (...a) => { if (a[0] === "farming_farms") farmReads++; return st.get(...a); }, run: (...a) => { if (/settings/.test(sql)) version++; return st.run(...a); }, all: (...a) => st.all(...a) }; } };
  if (withVersion) Object.defineProperty(db, "settingsVersion", { get: () => version });
  const routes = {}, reg = m => (p, f) => { routes[`${m} ${p}`] = f; };
  plugin.init({ db, log() {}, http: { get: reg("get"), put: reg("put") }, bots: { onConnect() {}, live: () => [] } });
  const call = async (r, body) => { let out; await routes[r]({ body }, { json: x => { out = x; }, status() { return this; } }); return out; };
  return { raw, call, farmReads: () => farmReads, bump: () => { version++; } };
}
const A = { name: "A", min: { x: 0, y: 0, z: 0 }, max: { x: 5, y: 5, z: 5 } }, B = { name: "B", min: { x: 9, y: 0, z: 9 }, max: { x: 12, y: 5, z: 12 } };
test("boxes: kept between settings writes, saved boxes show at once (0.1.2)", async () => {
  const t = boot(true);
  let v = await t.call("put /zones", { list: [A] });
  assert.equal(v.boxes.length, 1);
  const before = t.farmReads();
  for (let i = 0; i < 100; i++) assert.equal((await t.call("get /zones")).boxes.length, 1);
  assert.ok(t.farmReads() - before <= 1, `boxes built again ${t.farmReads() - before} times for 100 asks`);
  v = await t.call("put /zones", { list: [A, B] });
  assert.equal(v.boxes.length, 2, "saved boxes show at once");
  t.raw.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('zones_config',?)").run(JSON.stringify({ enabled: false })); t.bump();
  assert.equal((await t.call("get /zones")).boxes.length, 0, "a settings write from elsewhere shows once the counter moves");
});
test("boxes on a core without the settings counter: kept for 5 s as before (0.1.2)", async () => {
  const t = boot(false);
  const v = await t.call("put /zones", { list: [A] });
  assert.equal(v.boxes.length, 1);
  const before = t.farmReads();
  for (let i = 0; i < 20; i++) assert.equal((await t.call("get /zones")).boxes.length, 1);
  assert.ok(t.farmReads() - before <= 1, "kept within 5 s");
});
test("rules: a keep-out box costs, a no-edit box only stops digging and placing (0.1.2)", () => {
  const Z = require("../src/zones");
  const k = Z.box({ min: { x: 0, y: 0, z: 0 }, max: { x: 5, y: 5, z: 5 }, below: 0, above: 0 });
  const n = Z.box({ kind: "noEdit", min: { x: 10, y: 0, z: 0 }, max: { x: 15, y: 5, z: 5 }, below: 0, above: 0 });
  const r = Z.rules({ zones: () => [n, k], cost: 60 });
  assert.equal(r.step({ position: { x: 1, y: 1, z: 1 } }), 60); assert.equal(r.step({ position: { x: 11, y: 1, z: 1 } }), 0);
  assert.equal(r.edit({ position: { x: 11, y: 1, z: 1 } }), Infinity); assert.equal(r.edit({ position: { x: 1, y: 1, z: 1 } }), Infinity);
  assert.equal(r.active({ x: 11, y: 1, z: 1 }), null); assert.equal(r.active({ x: 1, y: 1, z: 1 }).name, "zone");
});
