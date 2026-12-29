"use strict";
// Ways the pathfinder doesn't know (src/bot/ways.js): ladders down, doors, hatches, water, drops, gaps.
const test = require("node:test"), assert = require("node:assert");
const { createWorld, everydayRules, Vec3, goals } = require("./support/walk-world");
const walking = require("../src/bot/walking"), ways = require("../src/bot/ways"), resets = require("../src/bot/route-resets"), switches = require("../src/utils/core-switches");
let waysOn = true; Object.defineProperty(switches.on, "ways", { get: () => waysOn, set: () => {} });   // they start off, and the saved settings are read again now and then
const S = "stone";
async function course({ build, start, size = 3, rules }, run) {
  const w = await createWorld({ build, size });
  try {
    const bot = await w.join("walker", new Vec3(...start), { prepare: b => { resets.install(b); walking.install(b); } });
    const m = everydayRules(bot); rules?.(m); bot.pathfinder.setMovements(m);
    const p = w.players.get("walker");
    const go = async (x, y, z, ms = 25000) => {
      let t; await Promise.race([bot.pathfinder.goto(new goals.GoalBlock(x, y, z)), new Promise((_, no) => { t = setTimeout(() => no(new Error(`too long, at ${bot.entity.position}`)), ms); })]).finally(() => clearTimeout(t));
      const q = bot.entity.position; assert.ok(Math.abs(q.x - x - 0.5) < 0.9 && Math.abs(q.z - z - 0.5) < 0.9 && Math.abs(q.y - y) < 0.95, `at ${q}, not ${x}, ${y}, ${z}`);
      assert.deepEqual(p.falls, [], "no fall that hurts"); assert.equal(p.void, 0); assert.equal(p.setbacks, 0, "nothing taken back");
    };
    await run({ w, bot, p, go });
  } finally { w.close(); }
}
const door = (w, x, y, z, facing, open = false, name = "oak_door") => { for (const [half, h] of [["lower", y], ["upper", y + 1]]) w.set(x, h, z, name, { facing, half, hinge: "left", open, powered: false }); };
const ladder = (w, x, y1, y2, z) => { for (let y = y1; y <= y2; y++) w.set(x, y, z, "ladder", { facing: "west", waterlogged: false }); };

test("stairs that go straight down, one block wide", async () => course({
  build: w => { w.fill([0, 55, 0], [22, 68, 4], S); w.fill([1, 65, 1], [4, 67, 3], "air"); for (let i = 0; i < 6; i++) w.fill([5 + i, 64 - i, 2], [5 + i, 66 - i, 2], "air"); w.fill([11, 59, 1], [16, 62, 3], "air"); }, start: [2.5, 65, 2.5]
}, async ({ go }) => { await go(15, 59, 2); await go(2, 65, 2); }));

test("down a ladder from its top, and up again", async () => course({
  build: w => { w.fill([0, 64, 0], [8, 64, 4], S); w.fill([5, 65, 0], [10, 71, 4], S); ladder(w, 4, 65, 71, 2); }, start: [8.5, 72, 2.5]
}, async ({ go }) => { await go(1, 65, 2); await go(8, 72, 2); }));

test("through a shut hatch over a ladder, both ways", async () => course({
  build: w => { w.fill([0, 64, 0], [8, 64, 4], S); w.fill([0, 69, 0], [8, 69, 4], S); w.fill([5, 65, 2], [5, 69, 2], S); ladder(w, 4, 65, 69, 2); w.set(4, 70, 2, "oak_trapdoor", { facing: "west", half: "bottom", open: false, powered: false, waterlogged: false }); }, start: [1.5, 65, 2.5]
}, async ({ go, p }) => { await go(7, 70, 3); await go(1, 65, 2); assert.ok(p.opened >= 1); }));

const HOUSE = w => { w.fill([0, 64, 0], [14, 64, 4], S); w.fill([7, 65, 0], [7, 67, 4], S); };
test("opens a door when there is no other way, and shuts it behind itself", async () => course({
  build: w => { HOUSE(w); door(w, 7, 65, 2, "east"); }, start: [1.5, 65, 2.5]
}, async ({ w, go, p }) => { await go(12, 65, 2); assert.equal(p.opened, 2); assert.equal(w.at(7, 65, 2).props.open, false); }));
test("walks through an open door without touching it", async () => course({
  build: w => { HOUSE(w); door(w, 7, 65, 2, "west", true); }, start: [1.5, 65, 2.5]
}, async ({ go, p }) => { await go(12, 65, 2); assert.equal(p.opened, 0); }));
test("leaves a shut door alone when there is a way around", async () => course({
  build: w => { HOUSE(w); w.fill([7, 65, 4], [7, 67, 4], "air"); door(w, 7, 65, 1, "east"); }, start: [1.5, 65, 1.5]
}, async ({ go, p }) => { await go(12, 65, 1); assert.equal(p.opened, 0); }));
test("an iron door is a wall", async () => course({
  build: w => { HOUSE(w); door(w, 7, 65, 2, "east", false, "iron_door"); }, start: [1.5, 65, 2.5]
}, async ({ go, p }) => { await assert.rejects(go(12, 65, 2), /No path to the goal/); assert.equal(p.opened, 0); }));
test("a gate with an animal beside it stays shut; without one it opens and shuts again", async () => course({
  build: w => { w.fill([0, 64, 0], [14, 64, 4], S); w.fill([7, 65, 0], [7, 65, 4], "oak_fence"); w.set(7, 65, 2, "oak_fence_gate", { facing: "east", in_wall: false, open: false, powered: false }); }, start: [1.5, 65, 2.5]
}, async ({ w, bot, go, p }) => {
  bot.entities[99] = { id: 99, type: "animal", name: "cow", position: new Vec3(9.5, 65, 2.5), width: 0.9, height: 1.4 };
  await assert.rejects(go(12, 65, 2), /No path to the goal/); assert.equal(p.opened, 0);
  delete bot.entities[99]; bot.entity.position.x += 0; await go(12, 65, 3 - 0); assert.equal(p.opened, 2); assert.equal(w.at(7, 65, 2).props.open, false);
}));

test("swims across, and up from the bottom", async () => course({
  build: w => { w.fill([0, 58, 0], [18, 64, 4], S); w.fill([4, 59, 0], [12, 64, 4], "water"); }, start: [1.5, 65, 2.5]
}, async ({ w, bot, p, go }) => { await go(16, 65, 2); w.teleport(p, new Vec3(8.5, 59, 2.5)); await new Promise(r => setTimeout(r, 300)); await go(1, 65, 2); }));
test("dives through a flooded passage", async () => course({
  build: w => { w.fill([0, 58, 0], [20, 68, 4], S); w.fill([1, 65, 1], [3, 67, 3], "air"); w.fill([4, 61, 2], [4, 67, 2], "air"); w.fill([4, 61, 2], [4, 64, 2], "water"); w.fill([5, 61, 2], [9, 62, 2], "water"); w.fill([10, 61, 2], [10, 67, 2], "air"); w.fill([10, 61, 2], [10, 64, 2], "water"); w.fill([11, 65, 1], [16, 67, 3], "air"); }, start: [1.5, 65, 2.5]
}, async ({ go }) => { await go(15, 65, 2); }));

for (const [what, fill] of [["flooded", "water"], ["dry", "air"]]) test(`along the bottom of deep water into a ${what} passage`, async () => course({
  build: w => { w.fill([0, 58, 0], [20, 70, 6], S); w.fill([2, 60, 1], [12, 64, 5], "water"); w.fill([13, 60, 3], [18, 61, 3], fill); }, start: [3.5, 60, 3.5]
}, async ({ go, bot }) => { let stuck = 0; bot.on("path_reset", why => { if (why === "stuck") stuck++; }); await go(17, 60, 3); assert.equal(stuck, 0); }));

test("drops three blocks when nothing else leads there, but not into a pit it can't leave", async () => course({
  build: w => { w.fill([0, 64, -6], [20, 64, 24], S); w.fill([0, 65, 0], [6, 67, 4], S); w.fill([2, 60, 14], [8, 64, 20], S); w.fill([3, 62, 15], [7, 64, 19], "air"); }, start: [3.5, 68, 2.5]
}, async ({ go }) => { await go(12, 65, 2); await assert.rejects(go(5, 62, 17), /No path to the goal/); }));
test("jumps a gap of one block, also over nothing, but not one of three", async () => course({
  build: w => { w.fill([0, 64, 0], [5, 64, 2], S); w.fill([7, 64, 0], [12, 64, 2], S); w.fill([16, 64, 0], [20, 64, 2], S); }, start: [1.5, 65, 1.5]
}, async ({ go }) => { await go(11, 65, 1); await go(1, 65, 1); await assert.rejects(go(18, 65, 1), /No path to the goal/); }));

test("goes around magma, and over it when there is no other way", async () => course({
  build: w => { w.fill([0, 64, 0], [14, 64, 6], S); w.fill([6, 64, 0], [7, 64, 5], "magma_block"); }, start: [1.5, 65, 1.5]
}, async ({ w, bot, go }) => {
  let hot = 0; const look = () => { const q = bot.entity.position; if (bot.entity.onGround && w.at(Math.floor(q.x), 64, Math.floor(q.z)).name === "magma_block") hot++; };
  bot.on("physicsTick", look); await go(12, 65, 1); assert.equal(hot, 0); w.fill([6, 64, 6], [7, 64, 6], "magma_block"); await go(1, 65, 1); assert.ok(hot > 0);
}));

test("rules of other plugins count for these steps too", async () => course({
  build: w => { HOUSE(w); door(w, 7, 65, 2, "east"); }, start: [1.5, 65, 2.5], rules: m => m.exclusionAreasStep.push(b => b?.position?.x >= 7 && b.position.x <= 8 ? 100 : 0)
}, async ({ go, p }) => { await assert.rejects(go(12, 65, 2), /No path to the goal/); assert.equal(p.opened, 0); }));

test("the setting takes these ways out again", async () => course({
  build: w => { w.fill([0, 64, 0], [8, 64, 4], S); w.fill([5, 65, 0], [10, 71, 4], S); ladder(w, 4, 65, 71, 2); }, start: [8.5, 72, 2.5]
}, async ({ go }) => { waysOn = false; try { await assert.rejects(go(1, 65, 2, 8000), /No path to the goal/); } finally { waysOn = true; } }));

test("while it looks for another way, stop and another goal end the walk at once", async () => course({
  build: w => { w.fill([0, 64, -20], [48, 64, 24], S); w.fill([0, 65, 0], [6, 71, 4], S); }, start: [3.5, 72, 2.5]
}, async ({ bot }) => {
  let loose = false, asking = null; Object.defineProperty(bot.torikWalking, "loose", { get: () => loose, set: v => { loose = v; if (v && asking) { const f = asking; asking = null; f(); } } });
  const during = f => new Promise(done => { asking = () => { const t = Date.now(); f(); done(t); }; }), far = x => new goals.GoalBlock(x, 65, 2);
  let t = during(() => bot.pathfinder.stop()); await assert.rejects(bot.pathfinder.goto(far(12)), /Path was stopped/);
  assert.ok(Date.now() - await t < 200); assert.equal(bot.pathfinder.goal, null);
  let next; t = during(() => { next = bot.pathfinder.goto(new goals.GoalBlock(1, 72, 1)); }); await assert.rejects(bot.pathfinder.goto(far(13)), /goal was changed/);
  assert.ok(Date.now() - await t < 200); await next; assert.equal(Math.floor(bot.entity.position.x), 1);
}));
