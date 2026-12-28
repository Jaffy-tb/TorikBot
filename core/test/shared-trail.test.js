// Walk back the way it came when the pathfinder finds no path (core/src/shared/trade/trail.js
// and fence.js walk). The owner: the trading bot pathed up to the dumpchest, then "No path" back.
const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("events");
const { Vec3 } = require("vec3");
const speed = require("../src/bot/speed");
const { makeTrail } = require("../src/shared/trade/trail");
const { walk, makeFence, fenced } = require("../src/shared/trade/fence");

function fakeBot(at) {
  const bot = new EventEmitter();
  const stone = p => ({ name: "stone", position: p, shapes: [[0, 0, 0, 1, 1, 1]], boundingBox: "block" });
  const air = p => ({ name: "air", position: p, shapes: [], boundingBox: "empty" });
  Object.assign(bot, { entity: { position: at, onGround: true, eyeHeight: 1.62, velocity: new Vec3(0, 0, 0) },
    blockAt: p => p.y < 80 ? stone(p) : air(p), lookAt: async p => { bot.look = p; }, keys: {},
    setControlState(k, v) { bot.keys[k] = v; }, clearControlStates() { bot.keys = {}; },
    pathfinder: { setGoal() {}, movements: { exclusionAreasStep: [] }, goto: async () => { throw new Error("No path to the goal!"); }, getPathTo: () => ({ status: "success" }) } });
  bot.tick = setInterval(() => {
    if (!bot.keys.forward || !bot.look) return;
    const p = bot.entity.position, dx = bot.look.x - p.x, dz = bot.look.z - p.z, d = Math.hypot(dx, dz); if (d < .01) return;
    bot.entity.position = new Vec3(p.x + dx / d * Math.min(.2, d), p.y, p.z + dz / d * Math.min(.2, d));
    bot.emit("move");
  }, 10);
  return bot;
}
const goalNear = (x, y, z, r) => ({ x, y, z, isEnd: p => Math.hypot(p.x - x, p.y - y, p.z - z) <= r });

test("no path back: walks the recorded route in reverse, then arrives", async () => {
  speed.useMode?.("exact");
  const bot = fakeBot(new Vec3(.5, 80, .5));
  try {
    const trail = makeTrail(bot);
    // It walked an L: east 6 blocks, then south 6 (the way up to the dumpchest).
    for (let x = 0; x <= 6; x += .5) { bot.entity.position = new Vec3(.5 + x, 80, .5); bot.emit("move"); }
    for (let z = 0; z <= 6; z += .5) { bot.entity.position = new Vec3(6.5, 80, .5 + z); bot.emit("move"); }
    assert.ok(trail.points.length > 10);
    const says = [];
    await walk(bot, goalNear(0, 80, 0, 1.5), { label: "the supply chest", trail, say: t => says.push(t) });
    assert.ok(bot.entity.position.distanceTo(new Vec3(.5, 80, .5)) < 1.2, `back near the start (${bot.entity.position})`);
    assert.ok(says.some(t => /walking back the way it came/.test(t)));
  } finally { clearInterval(bot.tick); }
});

test("still no path: the error says where the bot is and that the walking area blocks it", async () => {
  const bot = fakeBot(new Vec3(.5, 80, .5));
  try {
    const fence = makeFence([{ x: 0, y: 80, z: 0 }], { margin: 8 });
    await fenced(bot, fence, async () => {
      await assert.rejects(walk(bot, goalNear(5, 80, 5, 1), { fence }), /No path to the goal! \(bot at 0, 80, 0; a path exists but it leaves the walking area/);
      bot.pathfinder.getPathTo = () => ({ status: "noPath" });
      await assert.rejects(walk(bot, goalNear(5, 80, 5, 1), { fence }), /no path even outside the walking area/);
      await assert.rejects(walk(bot, goalNear(50, 80, 5, 1), { fence, label: "a villager" }), /a villager at 50, 80, 5 is outside the walking area/);
    });
  } finally { clearInterval(bot.tick); }
});

test("a teleport starts a new trail", () => {
  const bot = fakeBot(new Vec3(.5, 80, .5));
  clearInterval(bot.tick);
  const trail = makeTrail(bot);
  for (let x = 0; x <= 3; x += 1) { bot.entity.position = new Vec3(.5 + x, 80, .5); bot.emit("move"); }
  bot.entity.position = new Vec3(500, 80, 500); bot.emit("move");
  assert.equal(trail.points.length, 1);
  trail.stop();
});
