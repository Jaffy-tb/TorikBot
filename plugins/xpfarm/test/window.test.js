// 1.5.5: a window left open (the server answered a click late) is closed at the stand spot
// after 20 s, so Kill Aura can swing again; a window that has only just opened is left alone.
const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { Vec3 } = require("vec3");
const store = require("../src/store");
const { createRunner } = require("../src/runner");
const wait = ms => new Promise(r => setTimeout(r, ms));

function fakeBot() {
  const bot = new EventEmitter();
  bot.entity = { position: new Vec3(0.5, 64, 0.5), eyeHeight: 1.62 };
  bot.experience = { level: 5, points: 0 };
  bot.entities = {};
  bot.inventory = { slots: new Array(46).fill(null), items: () => [] };
  bot.quickBarSlot = 0; bot.setQuickBarSlot = i => { bot.quickBarSlot = i; };
  bot.blockAt = p => ({ name: "air", position: p, getProperties: () => ({}) });
  bot.lookAt = async () => {};
  bot.pathfinder = { goals: [], goto: async g => { bot.pathfinder.goals.push(g); bot.entity.position = new Vec3(g.x + 0.5, g.y, g.z + 0.5); }, setGoal() {}, setMovements() {} };
  bot.clearControlStates = () => {};
  bot.closed = []; bot.closeWindow = w => { bot.closed.push(w); if (bot.currentWindow === w) bot.currentWindow = null; };
  return bot;
}
const goals = { GoalBlock: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } }, GoalNear: class { constructor(x, y, z, r) { Object.assign(this, { x, y, z, r }); } } };

function runnerFor(bot) {
  const logs = [], combat = { setOverride() {}, clearOverride() {}, isEscaping: () => false, stats: () => null };
  let t = 1000000;
  const cfg = { type: "grinder", spot: "0 64 0", targets: "zombie" };
  const r = createRunner({ bot, id: 3, config: () => ({ ...store.validate(cfg, store.DEFAULTS), type: "grinder" }), online: () => true, goals, napScale: 0.02,
    notify() {}, log: (kind, text) => logs.push(text), shared: () => ({ combat }), now: () => t });
  return { r, logs, tick: s => { t += s * 1000; } };
}

test("a window left open at the stand spot is closed after 20 s", async () => {
  const bot = fakeBot(), { r, logs, tick } = runnerFor(bot);
  bot.currentWindow = { id: 7, type: "minecraft:generic_9x6" };
  r.start(); await wait(250);
  assert.strictEqual(bot.closed.length, 0, "not at once: another job may be using it");
  tick(25); await wait(250);
  assert.strictEqual(bot.closed.length, 1);
  assert.ok(logs.some(l => /closing a generic_9x6 window nobody is using/.test(l)), logs.join(" | "));
  tick(60); await wait(150);
  assert.strictEqual(bot.closed.length, 1, "nothing more to close");
  r.stop();
});

test("a new window starts the 20 s again", async () => {
  const bot = fakeBot(), { r, tick } = runnerFor(bot);
  bot.currentWindow = { id: 7, type: "minecraft:generic_9x3" };
  r.start(); await wait(250);
  tick(15); await wait(120);
  bot.currentWindow = { id: 8, type: "minecraft:generic_9x3" }; await wait(120);
  tick(15); await wait(250);
  assert.strictEqual(bot.closed.length, 0, "window 8 is only 15 s old");
  tick(10); await wait(250);
  assert.strictEqual(bot.closed.length, 1); assert.strictEqual(bot.closed[0].id, 8);
  r.stop();
});
