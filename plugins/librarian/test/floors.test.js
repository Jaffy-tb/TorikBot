// The hard emerald floor (1.4.30): off by default; under it no run buys books, rushed or not.
const test = require("node:test");
const assert = require("node:assert");
const { DatabaseSync } = require("node:sqlite");
const { hardFloor } = require("../src/floors");
const store = require("../src/store");
function db() { const d = new DatabaseSync(":memory:"); d.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)"); return d; }

test("off by default: a new settings store has hardEmeraldFloor 0, and 0 never holds a run back", () => {
  const c = store.create(db()).config();
  assert.equal(c.hardEmeraldFloor, 0);
  assert.equal(hardFloor(c, 0, 0, "anvil rush"), "");
  assert.equal(hardFloor({}, 0, 0, "timer"), "");
});
test("under the floor: timer, restock and anvil rush runs wait, and the message says why", () => {
  const cfg = { hardEmeraldFloor: 5000 };
  for (const reason of ["timer", "restock", "anvil rush"]) {
    const m = hardFloor(cfg, 4000, 300, reason);
    assert.match(m, /only 4300 emeralds \(under the hard floor of 5000\)/, reason);
    assert.match(m, /rushed or not/, reason);
  }
});
test("carried emeralds count, and exactly the floor is enough", () => {
  const cfg = { hardEmeraldFloor: 5000 };
  assert.equal(hardFloor(cfg, 4000, 1000, "timer"), "");
  assert.equal(hardFloor(cfg, 5000, 0, "timer"), "");
  assert.notEqual(hardFloor(cfg, 4999, 0, "timer"), "");
});
test("Run now and scan still go ahead; an unknown storage count never holds a run back", () => {
  const cfg = { hardEmeraldFloor: 5000 };
  assert.equal(hardFloor(cfg, 0, 0, "Run now"), "");
  assert.equal(hardFloor(cfg, 0, 0, "scan"), "");
  assert.equal(hardFloor(cfg, Infinity, 0, "timer"), "");
});
test("the setting is checked: whole numbers, never below 0", () => {
  const s = store.create(db());
  assert.equal(s.setConfig({ hardEmeraldFloor: "4321.9" }).hardEmeraldFloor, 4321);
  assert.equal(s.setConfig({ hardEmeraldFloor: -5 }).hardEmeraldFloor, 0);
  assert.throws(() => s.setConfig({ hardEmeraldFloor: "lots" }), /hardEmeraldFloor must be a number/);
  assert.equal(s.config().emeraldFloor, 4000, "the saver keeps its own value");
});
