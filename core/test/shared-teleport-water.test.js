// Deep water: waiting to stand still only makes the bot sink, so the teleport command goes out within about a second.
const test = require("node:test");
const assert = require("node:assert");
const { Vec3 } = require("vec3");
const { teleportStill, standStill } = require("../src/shared/teleport");
function world(entity, onChat = () => {}) {
  const bot = { sent: [], entity: { position: new Vec3(0, 60, 0), velocity: new Vec3(0, 0, 0), ...entity }, clearControlStates() {}, pathfinder: { setGoal() {} } };
  bot.chat = m => { bot.sent.push([m, Date.now()]); onChat(bot); }; return bot;
}
test("afloat: /rtp goes out before a drowning alarm at 5 seconds would stop it", async () => {
  const t0 = Date.now(), bot = world({ isInWater: true, onGround: false }, b => { b.entity.position = new Vec3(900, 65, 0); });
  assert.equal(await teleportStill(bot, "/rtp", { waitMs: 5000, minDistance: 32, interrupted: () => Date.now() - t0 > 5000 }), true);
  assert.equal(bot.sent.length, 1); assert.ok(bot.sent[0][1] - t0 < 2500, `sent after ${bot.sent[0][1] - t0} ms`);
});
test("a jump out of the water onto the ground still counts as standing still", async () => {
  const bot = world({ isInWater: true, onGround: false }); setTimeout(() => Object.assign(bot.entity, { isInWater: false, onGround: true }), 400);
  assert.equal(await standStill(bot), true);
});
test("in the air (falling) it still waits for the ground", async () => {
  const bot = world({ isInWater: false, onGround: false }); setTimeout(() => { bot.entity.onGround = true; }, 1600);
  assert.equal(await standStill(bot), true);
});
for (const [where, y, low] of [["at the surface", 64, 62.5], ["on the bottom", 44, 43.9]]) test(`a real bot ${where} swims until it is taken away, and lets go of the key then`, async () => {
  const { createWorld } = require("./support/walk-world");
  const w = await createWorld({ size: 2, build: w => { w.fill([-16, 40, -16], [24, 64, 24], "stone"); w.fill([0, 44, 0], [8, 64, 8], "water"); } });
  try {
    const bot = await w.join("swimmer", new Vec3(4.5, y, 4.5)), p = w.players.get("swimmer"); let at = 0, lowest = 99, highest = 0;
    p.c.on("chat_command", () => { at = Date.now(); setTimeout(() => w.teleport(p, new Vec3(20.5, 65, 20.5)), 4000); });
    bot.on("physicsTick", () => { const { x, y } = bot.entity.position; if (x < 10) { lowest = Math.min(lowest, y); highest = Math.max(highest, y); } });
    const t0 = Date.now(); assert.equal(await teleportStill(bot, "/rtp", { waitMs: 9000, minDistance: 12 }), true);
    assert.ok(at - t0 < 2500, `sent after ${at - t0} ms`); if (y === 44) assert.ok(highest > 55, `only up to ${highest}`); assert.ok(lowest > low, `sank to ${lowest}`); assert.equal(bot.controlState.jump, false);
  } finally { w.close(); }
});

test("asked too soon, it waits as long as the server says and sends the command once more", async () => {
  const { tooSoon } = require("../src/shared/teleport"), hooks = new Set(), say = m => { for (const f of [...hooks]) f(m); };
  assert.equal(tooSoon("You must wait 17 seconds before using this again"), 17); assert.equal(tooSoon("Cooldown: 1 minute"), 60); assert.equal(tooSoon("Please wait 3.2s"), 4);
  for (const m of ["Teleporting in 5 seconds, don't move", "<Somebody> wait 10 seconds", "Somebody: wait 10 seconds", "wait here"]) assert.equal(tooSoon(m), 0, m);
  const bot = world({ isInWater: false, onGround: true }, b => { if (b.sent.length === 1) say("You need to wait 1 second before you can do that"); else setTimeout(() => { b.entity.position = new Vec3(900, 65, 0); }, 300); });
  bot.on = (e, f) => hooks.add(f); bot.removeListener = (e, f) => hooks.delete(f);
  assert.equal(await teleportStill(bot, "/rtp", { waitMs: 1500, minDistance: 32 }), true); assert.equal(bot.sent.length, 2); assert.ok(bot.sent[1][1] - bot.sent[0][1] >= 2400);
});
