// rc.61: a plugin holds a bot (bot.torikHold, combat's hide from a trace): walking waits.
const test = require("node:test");
const assert = require("node:assert");
const { heldBack } = require("../src/bot/navigation");

test("heldBack waits while the bot is held and returns once it is let go", async () => {
  let release; const bot = { torikHold: new Promise(r => { release = r; }) };
  let done = false; const p = heldBack(bot).then(() => { done = true; });
  await new Promise(r => setTimeout(r, 30));
  assert.equal(done, false);
  bot.torikHold = null; release();
  await p; assert.equal(done, true);
  await heldBack({});   // not held: returns at once
});
