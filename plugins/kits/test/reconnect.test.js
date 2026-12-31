// A changed VPN: the new connection can be there before the old one's "end" (cores before rc.174).
const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { DatabaseSync } = require("node:sqlite");
const runner = require("../src/runner"), made = [];
runner.createRunner = o => { const r = { bot: o.bot, id: o.id, on: false, state: {}, start() { r.on = true; }, stop() { r.on = false; }, alive: () => r.on, view: () => ({}) }; made.push(r); return r; };

test("the kits bot and a helper go on with the new connection, whichever comes first", t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const db = new DatabaseSync(":memory:"); db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)");
  const s = require("../src/store").create(db, { itemName: n => n, stackSize: () => 1, isGear: () => true });
  s.setConfig({ botId: 1, helpers: [2] }); s.setRunning(true);
  globalThis.TorikBotShared = { jobs: {} };
  let connect; const nop = () => {}, plugin = require("../index");
  plugin.init({ db, log: nop, lib: {}, bot: { goals: {} }, http: { get: nop, put: nop, post: nop, delete: nop }, bots: { list: () => [1, 2].map(id => ({ id, name: `Bot ${id}`, state: { status: "online" } })), notify: nop, onConnect: f => { connect = f; }, storageBotId: () => null, rolesChanged: nop } });
  t.after(() => plugin.shutdown?.());
  const join = id => { const b = Object.assign(new EventEmitter(), { _client: new EventEmitter(), entity: { position: {} } }); connect(b, { id }); return b; };
  const at = id => made.filter(r => r.on && r.id === id).map(r => r.bot), later = () => { for (let i = 0; i < 12; i++) t.mock.timers.tick(1000); };
  const old = [join(1), join(2)]; later();
  assert.deepEqual([at(1), at(2)], [[old[0]], [old[1]]]);
  const fresh = [join(1), join(2)];
  assert.deepEqual([at(1), at(2)], [[], []], "the old connection isn't worked with any more"); later();
  assert.ok(at(1).length === 1 && at(1)[0] === fresh[0]); assert.ok(at(2).length === 1 && at(2)[0] === fresh[1]);
  for (const b of old) b.emit("end"); later();
  assert.ok(at(1)[0] === fresh[0] && at(2)[0] === fresh[1], "the old one's end, late, changes nothing");
  for (const b of fresh) b.emit("end"); assert.deepEqual([at(1), at(2)], [[], []]);
  const last = join(1); later(); assert.ok(at(1).length === 1 && at(1)[0] === last, "the usual order");
});
