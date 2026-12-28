// Smoke test: the real job plugins load next to the controller with a fake core, register
// pause/resume, and follow the bot's Strict/Auto mode. Run from the plugins folder layout
// (controller next to fishing, gathering, mobfarm, crafting, smelting, inventory-drop).
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const fs = require("node:fs");
const Database = require("better-sqlite3");
const express = require("express");

const root = path.join(__dirname, "..", "..");
const has = name => fs.existsSync(path.join(root, name, "index.js"));

function fakeCtx(db, bots) {
  const noop = () => {};
  return {
    db, log: noop, logScoped: noop, config: {},
    bot: { getBot: () => null, getState: () => ({ status: "offline" }), goals: {}, events: { on: noop } },
    bots: { list: () => bots, storageBotId: () => 9, addStorageBotVeto: noop, onConnect: noop, notify: noop, addRole: noop, rolesChanged: noop },
    tasks: { register: noop, addGate: noop, enqueue: noop, active: () => [], busy: () => false, blocker: () => null, automationPaused: () => false, cancel: noop },
    http: express.Router(), commands: { register: noop }, status: { add: noop }, ui: { addPage: noop },
    schedule: { tick: noop, every: noop }, navigation: {}, cancellation: {}
  };
}

test("job plugins load with the controller and obey Strict / Auto", { skip: !["fishing", "gathering", "mobfarm", "crafting", "smelting", "inventory-drop"].every(has) }, () => {
  globalThis.TorikBotShared = {};
  const db = new Database(":memory:");
  db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT); CREATE TABLE tasks (id INTEGER PRIMARY KEY, status TEXT)");
  const bots = [{ id: 1, name: "A" }, { id: 2, name: "B" }, { id: 9, name: "Storage" }];
  for (const p of ["controller", "inventory-drop", "fishing", "gathering", "mobfarm", "crafting", "smelting"]) require(path.join(root, p)).init(fakeCtx(db, bots));
  const S = globalThis.TorikBotShared;
  for (const j of ["fishing", "gathering", "mobfarm"]) {
    assert.equal(S.jobs[j].kind, "ongoing", j);
    assert.equal(typeof S.jobs[j].pause, "function", j);
    assert.equal(typeof S.jobs[j].resume, "function", j);
  }
  assert.equal(S.jobs.crafting.kind, "on-demand");
  assert.equal(S.jobs.smelting.kind, "on-demand");
  assert.equal(typeof S.gathering.collect, "function");
  assert.equal(typeof S.smelting.order, "function");
  assert.equal(S.smelting.inputFor("iron_ingot"), "raw_iron");
  assert.equal(S.smelting.inputFor("glass"), "sand");

  // Bot 1 fishes (saved setting), Strict: crafting is refused; Auto: allowed; gathering never (two ongoing jobs).
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('fishing_bots', ?)").run(JSON.stringify({ 1: "auto" }));
  assert.match(S.controller.allows(1, "crafting"), /Strict/);
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('controller_bots', ?)").run(JSON.stringify({ 1: { mode: "auto" } }));
  assert.equal(S.controller.allows(1, "crafting"), null);
  assert.equal(S.controller.allows(1, "smelting"), null);
  assert.match(S.controller.allows(1, "gathering"), /one ongoing job/);

  // A smelting order the controller asks for gets its ref and reports status.
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('smelting_config', ?)").run(JSON.stringify({ enabled: true }));
  const o = S.smelting.order("iron_ingot", 5, { ref: "controller:3" });
  const st = S.smelting.orderStatus(o.id);
  assert.equal(st.amount, 5); assert.equal(st.status, "waiting");
});
