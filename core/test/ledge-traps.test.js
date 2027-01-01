// rc.187: a route that isn't complete doesn't drop the bot onto a ledge it can't get off again (route-resets.js avoidTraps).
const test = require("node:test"), assert = require("node:assert/strict");
const { createWorld, everydayRules, Vec3, goals } = require("./support/walk-world");
const { avoidTraps, install } = require("../src/bot/route-resets"), Move = require("mineflayer-pathfinder/lib/move");

// An upper floor (feet at 75) with a ledge 3 below its edge, glass in front of it, and the goal far below behind the glass.
async function scene(t, more = () => {}) {
  const w = await createWorld({ size: 3, build: ({ fill, set }) => {
    fill([-30, 60, -30], [30, 60, 30], "stone"); fill([-30, 61, -30], [30, 74, 0], "stone"); fill([-2, 72, 0], [2, 74, 0], "air"); fill([-30, 61, 1], [30, 80, 1], "white_stained_glass"); more({ fill, set }); } });
  t.after(() => w.close());
  const bot = await w.join("walker", new Vec3(0.5, 75, -4.5)), m = everydayRules(bot); m.maxDropDown = 4; bot.pathfinder.setMovements(m);
  const goal = new goals.GoalNear(0, 61, 10, 1);
  const route = (status = "timeout") => ({ status, path: [[0, 75, -4], [0, 75, -3], [0, 75, -2], [0, 75, -1], [0, 72, 0]].map(p => new Move(...p, 0, 1)) });
  const way = to => { let r; for (const s of bot.pathfinder.getPathFromTo(m, bot.entity.position, new goals.GoalNear(...to, 0), { timeout: 3000, tickTimeout: 3000 })) r = s.result; return r.status; };
  return { bot, route, way, traps: (r, g = goal) => avoidTraps(bot, r, g) };
}
test("the unfinished route ends at the edge, and the next search keeps off the ledge", async t => {
  const { bot, route, way, traps } = await scene(t); assert.equal(way([1, 72, 0]), "success");
  const r = route(); assert.equal(traps(r), 1); assert.equal(r.path.length, 4);
  assert.equal(way([1, 72, 0]), "noPath"); assert.equal(way([5, 75, -1]), "success");
  const stand = bot.entity.position.clone(); bot.entity.position.set(0.5, 72, 0.5); assert.equal(way([1, 72, 0]), "success", "a bot that is down there all the same can move"); bot.entity.position.update(stand);
  const whole = route("success"); assert.equal(traps(whole), 0); assert.equal(whole.path.length, 5, "a whole route may drop as before");
});
test("no trap: a step back up, a way on, or the goal itself is there", async t => {
  const up = await scene(t, ({ set }) => { set(1, 72, 0, "stone"); set(2, 72, 0, "stone"); set(2, 73, 0, "stone"); }), r = up.route();
  assert.equal(up.traps(r), 0); assert.equal(r.path.length, 5);
  const on = await scene(t, ({ fill }) => { fill([0, 72, 1], [0, 74, 1], "air"); fill([-30, 61, 2], [30, 71, 30], "stone"); }), q = on.route(); assert.equal(on.traps(q), 0, "through the hole in the glass");
  const there = await scene(t); assert.equal(there.traps(there.route(), new goals.GoalNear(1, 72, 0, 0)), 0);
});
test("a bridge over such a pit stays a way", async t => {
  const { route, way, traps } = await scene(t, ({ fill }) => fill([-2, 74, 0], [-1, 74, 0], "stone")); assert.equal(traps(route()), 1);
  assert.equal(way([1, 72, 0]), "noPath"); assert.equal(way([-2, 75, 0]), "success");
});
test("a later goal on such a ledge is reached all the same", async t => {
  const { bot, route, way, traps } = await scene(t); install(bot); traps(route()); assert.equal(way([1, 72, 0]), "noPath");
  bot.emit("goal_updated", new goals.GoalNear(1, 72, 0, 0)); assert.equal(way([1, 72, 0]), "success");
});
