// core/src/shared/spot.js: the farm spot keeper (Mob farm AFK spot, XP farm stand spot).
const test = require("node:test");
const assert = require("node:assert");
const { Vec3 } = require("vec3");
const { keeper } = require("../src/shared/spot");
const goals = { GoalBlock: class { constructor(x, y, z) { Object.assign(this, { x, y, z }); } } };
function fakeBot(at) {
  const bot = { entity: { position: at.clone() }, clearControlStates() {} };
  bot.pathfinder = { goals: [], movements: null, setMovements(m) { this.movements = m; }, setGoal() {},
    goto: async g => { bot.pathfinder.goals.push(g); bot.entity.position = new Vec3(g.x + 0.5, g.y, g.z + 0.5); } };
  return bot;
}
test("walks back with no digging; far away needs a return command", async () => {
  const bot = fakeBot(new Vec3(5.5, 64, 0.5)), said = [];
  const k = keeper(bot, { goals, status: (s, d) => said.push(d) });
  const c = { spot: { x: 0, y: 64, z: 0 }, tolerance: 1, walkMax: 50, returnCommand: "", spotName: "the stand spot" };
  assert.ok(!k.atSpot(c));
  await k.goTo(c, "test");
  assert.ok(k.atSpot(c));
  assert.match(said[0], /walking to the stand spot 0, 64, 0/);
  bot.entity.position = new Vec3(500, 64, 0);
  await assert.rejects(k.goTo(c), /further than it walks .*return command/);
});
