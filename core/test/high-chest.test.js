// rc.186: a chest that hangs 4 or 5 blocks above the floor. The walk to it looked for a place within 3 blocks, and there is
// none: seconds of searching on every visit, then "No path to the goal!", and only then it was opened from the floor.
const test = require("node:test"), assert = require("node:assert/strict");
const { createWorld, everydayRules, Vec3, goals } = require("./support/walk-world");
const { useChest } = require("../src/shared/trade/chests"), { walker } = require("../src/shared/hands"), { nearGoal } = require("../src/shared/open");

test("the place to walk to: within 3 blocks, or below a chest that is within reach from there", () => {
  const ends = (up, side = 1) => nearGoal(goals, { x: 12, y: 12 + up, z: 0 }).isEnd({ x: 12 - side, y: 12, z: 0 });
  assert.deepEqual([0, 2, 4, 5].map(up => ends(up)), [true, true, true, true]);
  assert.equal(ends(7), false, "out of reach"); assert.equal(ends(5, 3), false, "too far to the side");
  const g = nearGoal(goals, { x: 12, y: 12, z: 0 }), old = new goals.GoalNear(12, 12, 0, 3);
  for (let x = 6; x < 18; x++) for (let y = 11; y < 18; y++) assert.equal(g.isEnd({ x, y, z: 0 }), old.isEnd({ x, y, z: 0 }), "nothing changes at floor height");
});
test("a chest 4 blocks up is walked to and opened without a search for a place there isn't", { timeout: 60000 }, async t => {
  const w = await createWorld({ size: 3, build: ({ fill }) => { fill([-40, 64, -40], [40, 64, 40], "stone"); fill([12, 65, -6], [12, 72, 6], "stone"); fill([12, 69, 0], [12, 69, 0], "chest"); } });
  t.after(() => w.close());
  const bot = await w.join("opener", new Vec3(0.5, 65, 0.5)); bot.pathfinder.setMovements(everydayRules(bot));
  bot.openContainer = async () => ({ title: "Chest", slots: [], inventoryStart: 0, close() {} }); bot.closeWindow = () => {};
  const said = [], r = await useChest(bot, { x: 12, y: 69, z: 0 }, { goals, walk: walker(bot), say: x => said.push(x) }, async () => "opened");
  assert.equal(r.value, "opened"); assert.ok(!said.some(x => /trying to open it from here/.test(x)), said.join("\n"));
});
