"use strict";
// The movement test (bot/movement-test.js): one control held for a second, for any bot.
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { Vec3 } = require("vec3");
const stub = (path, exports) => { const id = require.resolve(path); require.cache[id] = { id, filename: id, loaded: true, exports }; };
let storageBot = null;
stub("../src/bot/connection", { getBot: () => storageBot });
stub("../src/config/settings", { storageMinY: 12 });
const movement = require("../src/bot/movement-test");

// A bot that moves a little with every step while a control is held.
function bot(y) {
  const b = { entity: { position: new Vec3(8, y, 8) }, _client: Object.assign(new EventEmitter(), { write() {} }), pathfinder: { setGoal() {} }, held: [], steps: 0 };
  let t = null;
  b.clearControlStates = () => { clearInterval(t); b.held = []; };
  b.setControlState = (c, on) => { if (!on) return; b.held.push(c); t = setInterval(() => { b.steps++; b.entity.position = b.entity.position.offset(0.2, 0, 0); }, 50); };
  movement.install(b); return b;
}
test("a bot that isn't the storage bot may be below the storage bot's lowest height, and walks the whole second", async () => {
  storageBot = bot(120); const other = bot(5), r = await movement.run(other, "forward");
  assert.ok(other.steps >= 15, `${other.steps} steps`); assert.ok(r.simulatedDistance > 2.5); assert.equal(r.end.y, 5); assert.deepEqual(other.held, []); assert.equal(movement.busy(), false);
});
test("the storage bot stops below its lowest height, and goes on above it", async () => {
  storageBot = bot(5); await assert.rejects(movement.run(storageBot, "forward"), /minimum storage/i); assert.ok(storageBot.steps < 5); assert.deepEqual(storageBot.held, []); assert.equal(movement.busy(), false);
  storageBot = bot(120); await movement.run(storageBot, "back"); assert.ok(storageBot.steps >= 15);
});
test("no storage bot at all, a lost connection, and a control that doesn't exist", async () => {
  storageBot = null; await movement.run(bot(-40), "left");
  const gone = bot(65); setTimeout(() => { gone._client.ended = true; }, 250); await assert.rejects(movement.run(gone, "forward"), /disconnected/); assert.deepEqual(gone.held, []);
  await assert.rejects(movement.run(bot(65), "up"), /Unknown/);
});
