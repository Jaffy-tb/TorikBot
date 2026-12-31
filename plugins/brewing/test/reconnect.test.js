// A changed VPN: the new connection can be there before the old one's "end" (cores before rc.174).
const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { DatabaseSync } = require("node:sqlite");
const runner = require("../src/runner"), made = [];
runner.createRunner = o => { const r = { bot: o.bot, id: o.id, on: false, state: {}, start() { r.on = true; }, stop() { r.on = false; }, alive: () => r.on, view: () => ({}) }; made.push(r); return r; };

test("the brewing bot goes on with the new connection, whichever comes first", t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const db = new DatabaseSync(":memory:"); db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)");
  const s = require("../src/store").create(db); s.setConfig({ botId: 1 }); s.setRunning(true);
  globalThis.TorikBotShared = { jobs: {} };
  let connect; const nop = () => {}, plugin = require("../index");
  plugin.init({ db, log: nop, lib: {}, bot: { goals: {} }, http: { get: nop, put: nop, post: nop, delete: nop }, bots: { list: () => [{ id: 1, name: "Bot 1", state: { status: "online" } }], notify: nop, onConnect: f => { connect = f; }, storageBotId: () => null, rolesChanged: nop } });
  t.after(() => plugin.shutdown?.());
  const join = () => { const b = Object.assign(new EventEmitter(), { entity: { position: {} } }); connect(b, { id: 1 }); return b; };
  const at = () => made.filter(r => r.on).map(r => r.bot), later = () => { for (let i = 0; i < 40; i++) t.mock.timers.tick(1000); };
  const old = join(); later(); assert.ok(at().length === 1 && at()[0] === old);
  const fresh = join(); assert.equal(at().length, 0, "the old connection isn't worked with any more"); later();
  assert.ok(at().length === 1 && at()[0] === fresh);
  old.emit("end"); later(); assert.ok(at().length === 1 && at()[0] === fresh, "the old one's end, late, changes nothing");
  fresh.emit("end"); assert.equal(at().length, 0);
});
