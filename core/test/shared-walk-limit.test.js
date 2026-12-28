const test = require("node:test");
const assert = require("node:assert");
const { walker } = require("../src/shared/hands");
const { walk } = require("../src/shared/trade/fence");
const wait = ms => new Promise(r => setTimeout(r, ms));
const fake = o => ({ pathfinder: { goto: () => new Promise(() => {}), setGoal() {} }, clearControlStates() {}, entity: { position: { floored: () => ({ offset: () => ({}) }), x: 0, y: 0, z: 0 } }, ...o });
const goal = { isEnd: () => false };

test("a walk's time limit runs out as before", async () => {
  const bot = fake(), at = Date.now();
  await Promise.all([assert.rejects(walker(bot)(goal, "x", 1200), /took too long/), assert.rejects(walk(bot, goal, { ms: 1200 }), /took too long/)]);
  assert.ok(Date.now() - at >= 1100 && Date.now() - at < 2500);
});
test("time while another feature holds the bot doesn't count; the holder's own walk does", async () => {
  const bot = fake(), at = Date.now(); let done = 0;
  bot.torikHold = Promise.resolve();
  const a = assert.rejects(walker(bot)(goal, "x", 1200), /took too long/).then(() => { done++; }), b = assert.rejects(walk(bot, goal, { ms: 1200 }), /took too long/).then(() => { done++; });
  await wait(2500); assert.equal(done, 0, "still waiting"); bot.torikHold = null;
  await Promise.all([a, b]); assert.ok(Date.now() - at >= 2500);
  const mine = fake({ torikHold: Promise.resolve(), torikHoldMine: () => true }); await assert.rejects(walker(mine)(goal, "x", 1000), /took too long/);
});
