"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const sw = require("../src/utils/core-switches");

test("rc.90: every core speed-up is on until its setting says off", () => {
  sw.reset();
  const logs = [];
  let rows = new Map();
  sw.start({ read: () => rows, log: (level, m) => logs.push([level, m]) });
  try {
    assert.deepEqual(Object.values(sw.on), [true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, false, true]);   // rc.189: twenty-one with core_walking_leaps, which starts off
    assert.equal(logs.length, 0, "nothing to say while all are on");
    rows = new Map([["core_entity_sweep", "off"], ["core_lazy_state", '"OFF"'], ["core_role_cache", "on"], ["core_fluid_memo", "maybe"]]);
    sw.refresh();
    assert.equal(sw.on.entitySweep, false); assert.equal(sw.on.lazyState, false, "a JSON string counts");
    assert.equal(sw.on.roleCache, true); assert.equal(sw.on.fluidMemo, true, "only off/false/0/no switch off");
    assert.equal(sw.on.statementCache, true); assert.equal(sw.on.fastBlockChanges, true); assert.equal(sw.on.liteBlockChanges, true);
    assert.equal(logs.length, 2, "each change is logged once");
    assert.match(logs[0][1], /entity_sweep switched off by the setting core_entity_sweep/);
    sw.refresh(); assert.equal(logs.length, 2, "no change, no log");
    rows = { core_entity_sweep: "on" };
    sw.refresh();
    assert.equal(sw.on.entitySweep, true); assert.equal(sw.on.lazyState, true, "a removed setting is on again");
    assert.equal(logs.length, 4);
    assert.deepEqual(sw.states(), { core_statement_cache: "on", core_role_cache: "on", core_fast_block_changes: "on", core_fluid_memo: "on", core_entity_sweep: "on", core_lazy_state: "on", core_lite_block_changes: "on", core_route_reset_filter: "on", core_partial_drop_guard: "on", core_physics_lite_blocks: "on", core_light_buffers: "on", core_lazy_light: "on", core_tick_check: "on", core_walking: "on", core_walking_ways: "on", core_walking_lava: "on", core_walking_lookout: "on", core_walking_leaps: "off", core_enderman_eyes: "on", core_fall_catch: "on", core_load_watch: "on" });
  } finally { sw.reset(); }
});

test("rc.90: a reader that fails leaves the switches as they were", () => {
  sw.reset();
  let fail = false;
  sw.start({ read: () => { if (fail) throw new Error("database is locked"); return new Map([["core_role_cache", "false"]]); }, log: () => {} });
  try {
    assert.equal(sw.on.roleCache, false);
    fail = true;
    assert.equal(sw.refresh(), false);
    assert.equal(sw.on.roleCache, false);
  } finally { sw.reset(); }
});

test("rc.90: readerFor reads the six settings in one query", () => {
  const { DatabaseSync } = require("node:sqlite");
  const d = new DatabaseSync(":memory:");
  d.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)");
  d.exec(`INSERT INTO settings VALUES('core_entity_sweep','"off"'),('core_path_budget','on'),('other','x')`);
  let queries = 0;
  const db = { prepare: s => { queries++; return d.prepare(s); } };
  const rows = sw.readerFor(db)();
  assert.equal(queries, 1);
  assert.deepEqual([...rows], [["core_entity_sweep", '"off"']]);
});

test("rc.90: the timer reads the settings every 2 s and stops", (t) => {
  sw.reset();
  t.mock.timers.enable({ apis: ["setInterval"] });
  let reads = 0;
  sw.start({ read: () => { reads++; return new Map(); }, log: () => {} });
  try {
    assert.equal(reads, 1, "read once at start");
    t.mock.timers.tick(sw.REFRESH_MS); assert.equal(reads, 2);
    t.mock.timers.tick(sw.REFRESH_MS); assert.equal(reads, 3);
    sw.start({}); t.mock.timers.tick(sw.REFRESH_MS); assert.equal(reads, 5, "a second start reads once more but adds no timer");
    sw.stop(); t.mock.timers.tick(10 * sw.REFRESH_MS); assert.equal(reads, 5);
  } finally { sw.reset(); }
});

test("the longer jumps are off until their setting says on", () => {
  sw.reset(); let rows = new Map(); sw.start({ read: () => rows, log: () => {} });
  try {
    assert.equal(sw.on.leaps, false); rows = new Map([["core_walking_leaps", '"on"']]); sw.refresh(); assert.equal(sw.on.leaps, true);
    rows = new Map([["core_walking_leaps", "maybe"]]); sw.refresh(); assert.equal(sw.on.leaps, false);
  } finally { sw.reset(); }
});
