const test = require("node:test");
const assert = require("node:assert");
const { teleportStill, homeStill } = require("../src/shared/teleport");
const wait = ms => new Promise(r => setTimeout(r, ms));
function fake() {
  const pos = (x, z) => ({ x, y: 64, z, distanceTo: o => Math.hypot(o.x - x, o.z - z), clone: () => pos(x, z) });
  const bot = { sent: [], halts: 0, entity: { position: pos(0, 0), velocity: { x: 0, y: 0, z: 0 }, onGround: true }, clearControlStates() { bot.halts++; }, pathfinder: { setGoal() {} } };
  bot.chat = m => { bot.sent.push(m); setTimeout(() => { bot.entity.position = pos(5000, 0); }, 300); };
  return bot;
}
test("a job's teleport waits while another feature holds the bot, without stopping its walk", async () => {
  const bot = fake(); bot.torikHold = Promise.resolve(); const p = teleportStill(bot, "/rtp", { waitMs: 5000 });
  await wait(1200); assert.deepEqual(bot.sent, []); assert.equal(bot.halts, 0); bot.torikHold = null;
  assert.equal(await p, true); assert.deepEqual(bot.sent, ["/rtp"]);
});
test("held during the warm-up: gives up; the holder's own teleport goes through", async () => {
  const bot = fake(); bot.chat = m => { bot.sent.push(m); bot.torikHold = Promise.resolve(); setTimeout(() => { bot.torikHold = null; }, 600); };
  assert.equal(await homeStill(bot, { homeCommand: "/home", rtpCommand: "/rtp", waitMs: 5000, arrived: () => false }), false); assert.deepEqual(bot.sent, ["/home"]);
  const mine = fake(); mine.torikHold = Promise.resolve(); mine.torikHoldMine = () => true; assert.equal(await teleportStill(mine, "/home", { waitMs: 5000 }), true);
});
