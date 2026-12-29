// rc.130: a bot with nothing to do never looks an enderman in the eye (core/src/bot/enderman-eyes.js).
const { test } = require("node:test"), assert = require("node:assert/strict"), { EventEmitter } = require("node:events"), { Vec3 } = require("vec3");
const { install, lookAway, DOWN } = require("../src/bot/enderman-eyes");
const mob = (name, x) => ({ name, position: new Vec3(x, 64, 0) });
function fake(over = {}) {
  const bot = Object.assign(new EventEmitter(), { entity: { yaw: 1, pitch: 0, position: new Vec3(0, 64, 0) }, entities: { 5: mob("enderman", 30) }, pathfinder: { goal: null, isMoving: () => false }, controlState: { forward: false }, looked: [] }, over);
  bot.look = async (yaw, pitch) => { bot.looked.push([yaw, pitch]); bot.entity.pitch = pitch; }; return bot;
}
test("an idle bot looks at its feet once and keeps its direction", async () => {
  const bot = fake(); assert.equal(await lookAway(bot, 1, {}), true); assert.deepEqual(bot.looked, [[1, DOWN]]); assert.equal(await lookAway(bot, 1, {}), false);
});
test("no enderman within 64 blocks: it looks where it likes", async () => {
  for (const entities of [{}, { 5: mob("cow", 3) }, { 5: mob("enderman", 65) }, { 5: { name: "enderman" } }]) assert.equal(await lookAway(fake({ entities }), 1, {}), false);
});
test("a bot that is doing something is left alone", async () => {
  for (const over of [{ pathfinder: { goal: {} } }, { pathfinder: { goal: null, isMoving: () => true } }, { targetDigBlock: {} }, { currentWindow: {} }, { usingHeldItem: true }, { torikHold: { why: "x" } }, { controlState: { back: true } }, { entity: null }])
    assert.equal(await lookAway(fake(over), 1, {}), false, Object.keys(over)[0]);
  const jobs = { broken: { has() { throw new Error("x"); } }, gathering: { has: () => false }, fishing: { has: id => id === 1 } };
  assert.equal(await lookAway(fake(), 1, jobs), false); assert.equal(await lookAway(fake(), 2, jobs), true);
});
test("it keeps watch while the bot is on, and stops when it leaves", async () => {
  const bot = fake(), wait = () => new Promise(r => setTimeout(r, 60)); install(bot, 1, { everyMs: 10 });
  await wait(); assert.equal(bot.entity.pitch, DOWN); bot.entity.pitch = 0.4; await wait(); assert.equal(bot.entity.pitch, DOWN);
  bot.emit("end"); bot.entity.pitch = 0.4; await wait(); assert.equal(bot.entity.pitch, 0.4);
});
