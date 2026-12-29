// Keeping the hand still before a command such as /sell hand (core/src/shared/hands.js).
const { test } = require("node:test"), assert = require("node:assert/strict"), { EventEmitter } = require("node:events");
const answers = require("../src/shared/answers"), { stalling } = require("./support/stalling-server");
const { steady, commandDone, STEADY, wrongHand } = require("../src/shared/hands"); STEADY.ms = 80; STEADY.maxMs = 600;
function hand(slot = 0) { let at = Date.now(); const bot = Object.assign(new EventEmitter(), { quickBarSlot: slot, still: () => Date.now() - at, turn(n) { if (n !== bot.quickBarSlot) at = Date.now(); bot.quickBarSlot = n; bot.emit("heldItemChanged"); } }); bot.setQuickBarSlot = n => bot.turn(n); return bot; }

test("it waits until the hand has been still, also when something turns it meanwhile", async () => {
  const bot = hand(); for (const ms of [40, 90]) setTimeout(() => bot.turn(5), ms);
  assert.equal(await steady(bot, 2), true); assert.equal(bot.quickBarSlot, 2); assert.ok(bot.still() >= 75, `${bot.still()} ms`); assert.equal(bot.listenerCount("heldItemChanged"), 0);
});
test("a hand that never stays still gives false, and check() can stop it", async () => {
  const bot = hand(), t = setInterval(() => bot.turn(5), 30); try { assert.equal(await steady(bot, 2), false); } finally { clearInterval(t); }
  await assert.rejects(steady(bot, 2, { check: () => { throw new Error("stopped"); } }), /stopped/); assert.equal(bot.listenerCount("heldItemChanged"), 0);
});
test("the answer to a sale of something else is told from a refusal", () => {
  for (const t of ["shop | You sold 9x Bread for $4.", "You've sold 1 Axe", "you have to hold an item in your hand"]) assert.ok(wrongHand(t), t);
  for (const t of ["You cannot sell that item", "Unknown command", "", null]) assert.ok(!wrongHand(t), String(t));
});

// ---- a server that stands still for longer than the hand is kept still ----
function seller(o) { const bot = hand(), server = stalling(bot, o); return { bot, server, sell: async (q = 2) => { const ok = await steady(bot, q); if (ok) bot.chat("/sell hand"); return ok; } }; }
test("a server that stands still for 3 seconds gets the command after the change of hand", async () => {
  const { server, sell } = seller(), t = Date.now(); server.stall(3000);
  assert.equal(await sell(), true); assert.deepEqual(server.sold, [2]); assert.ok(Date.now() - t >= 2900, `${Date.now() - t} ms`);
  assert.equal(await sell(4), true); assert.deepEqual(server.sold, [2, 4]);
});
test("no answer in time: no command, and the late answer doesn't count for the next question", async () => {
  const { bot, server, sell } = seller(); STEADY.answerMs = 150;
  try {
    server.stall(700); assert.equal(await sell(), false); assert.deepEqual(server.sold, []); assert.equal(bot.listenerCount("heldItemChanged"), 0);
    STEADY.answerMs = 15000; assert.equal(await sell(3), true); assert.deepEqual(server.sold, [3]);
  } finally { STEADY.answerMs = 15000; }
});
test("a hand turned while waiting for the answer: still first and asked again", async () => {
  const { bot, server, sell } = seller(); server.stall(500); setTimeout(() => bot.turn(5), 300);
  assert.equal(await sell(), true); assert.equal(bot.quickBarSlot, 2); assert.deepEqual(server.sold, [2]); assert.equal(server.asked(), 2);
});
test("a server that never answers: after two questions the still hand has to do", async () => {
  const { server, sell } = seller({ answers: false }); STEADY.answerMs = 100;
  try { assert.deepEqual([await sell(), await sell(), await sell()], [false, false, true]); } finally { STEADY.answerMs = 15000; }
  assert.equal(server.asked(), 2);
});
test("a server that stands still for very long is not taken for one that never answers", async () => {
  const { server, sell } = seller(); server.stall(1500); STEADY.answerMs = 200;
  try { for (let n = 0; n < 4; n++) assert.equal(await sell(), false); } finally { STEADY.answerMs = 15000; }
  assert.deepEqual(server.sold, []); assert.equal(await sell(), true); assert.deepEqual(server.sold, [2]);
});
test("check() also stops the wait for the answer, and a lost connection ends it", async () => {
  const { bot, server } = seller(); server.stall(3000); const t = Date.now();
  await assert.rejects(steady(bot, 2, { check: () => { if (Date.now() - t > 250) throw new Error("stopped"); } }), /stopped/);
  setTimeout(() => { bot._client.ended = true; }, 200); assert.equal(await steady(bot, 2), false); assert.ok(Date.now() - t < 1500);
});
test("after a command without a result the hand waits until the server has caught up", async () => {
  const { bot, server, sell } = seller({ late: true }); server.stallAtCommand(1500);
  assert.equal(await sell(), true); assert.deepEqual(server.sold, []);
  assert.equal(await commandDone(bot), true); assert.deepEqual(server.sold, [2]); bot.setQuickBarSlot(0);
});
test("requests of others on the same connection keep their place, also through ctx.lib", async () => {
  const { bot, server, sell } = seller(); server.stall(400); assert.equal(require("../src/shared").answers, answers);
  const other = answers.ask(bot, 100, { firstMs: 100 }); assert.equal(await other, false);
  assert.equal(await sell(), true); assert.deepEqual(server.sold, [2]); assert.equal(server.asked(), 2);
});
