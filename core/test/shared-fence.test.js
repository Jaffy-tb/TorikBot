// Trading/librarian walking area (core/src/shared/trade/fence.js).
const test = require("node:test");
const assert = require("node:assert");
const { makeFence, jobFence, fenced, goalSpot } = require("../src/shared/trade/fence");

const botAt = (x, y, z) => ({ entity: { position: { x, y, z } }, pathfinder: { movements: { exclusionAreasStep: [] } } });

test("box around the spots, grows to take in villagers", () => {
  const f = makeFence([{ x: 0, y: 80, z: 0 }, { x: -30, y: 62, z: 20 }], { margin: 16 });
  assert.ok(f.contains({ x: -40, y: 64, z: 30 }));
  assert.ok(!f.contains({ x: 17, y: 80, z: 0 }));
  assert.ok(!f.contains({ x: 0, y: 91, z: 0 }));
  f.grow([{ x: 40, y: 64, z: 0 }]);
  assert.ok(f.contains({ x: 30, y: 74, z: 0 }));
});

test("jobFence: refuses a bot far from the set spots, ignores same-named chests far away", () => {
  const anchors = [{ x: 3000000, y: 80, z: 5000000 }];
  const home = jobFence(botAt(3000005, 80, 5000000), { anchors, extra: [{ x: 5000, y: 48, z: 5000 }], margin: 16 });
  assert.ok(home.fence && !home.outside);
  assert.ok(!home.fence.contains({ x: 4990, y: 48, z: 4990 }));
  const wild = jobFence(botAt(3000253, 54, 5000000), { anchors, margin: 16 });
  assert.match(wild.outside, /outside its walking area.*25[34] blocks/);
  assert.equal(jobFence(botAt(0, 0, 0), { anchors, margin: 0 }).fence, null);
  // No spots set: the box is around the bot.
  assert.ok(jobFence(botAt(5, 54, 5), { margin: 16 }).fence.contains({ x: 20, y: 54, z: 5 }));
});

test("fenced puts the rule on the pathfinder only while the job runs", async () => {
  const bot = botAt(0, 64, 0), f = makeFence([{ x: 0, y: 64, z: 0 }], { margin: 8 });
  const steps = bot.pathfinder.movements.exclusionAreasStep;
  await fenced(bot, f, async () => {
    assert.equal(steps.length, 1);
    assert.equal(steps[0]({ position: { x: 3, y: 64, z: 3 } }), 0);
    assert.equal(steps[0]({ position: { x: 9, y: 64, z: 0 } }), 100);
  });
  assert.equal(steps.length, 0);
  await assert.rejects(fenced(bot, f, async () => { throw new Error("x"); }));
  assert.equal(steps.length, 0);
  assert.deepEqual(goalSpot({ x: 1, y: 2, z: 3, rangeSq: 4 }), { x: 1, y: 2, z: 3 });
  assert.equal(goalSpot({}), null);
});

test("jobFence: a bot standing in the villager search area may start (hall spot not set)", () => {
  const anchors = [{ x: 0, y: 80, z: 0 }], home = { center: anchors[0], radius: 32 };
  const r = jobFence(botAt(4, 63, -7), { anchors, margin: 16, home });
  assert.ok(!r.outside && r.fence.contains({ x: 4, y: 63, z: -7 }));
  assert.ok(jobFence(botAt(60, 63, 0), { anchors, margin: 16, home }).outside);
});
