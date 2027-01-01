"use strict";
// Ways the pathfinder doesn't know (src/bot/ways.js): ladders down, doors, hatches, water, drops, gaps.
const test = require("node:test"), assert = require("node:assert");
const { createWorld, everydayRules, Vec3, goals } = require("./support/walk-world");
const walking = require("../src/bot/walking"), ways = require("../src/bot/ways"), resets = require("../src/bot/route-resets"), switches = require("../src/utils/core-switches");
switches.on.leaps = true;   // off by default
switches.stop(); switches.start = () => {};   // these tests turn switches themselves; the database, once loaded, would turn them back every 2 s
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
// These are about this one step: without the longer jumps (leaps.js) that would lead around or across.
const short = run => async world => { switches.on.leaps = false; try { await run(world); } finally { switches.on.leaps = true; } };
const door = (w, x, y, z, facing, open = false, name = "oak_door") => { for (const [half, h] of [["lower", y], ["upper", y + 1]]) w.set(x, h, z, name, { facing, half, hinge: "left", open, powered: false }); };
const ladder = (w, x, y1, y2, z) => { for (let y = y1; y <= y2; y++) w.set(x, y, z, "ladder", { facing: "west", waterlogged: false }); };

test("stairs that go straight down, one block wide", async () => course({
  build: w => { w.fill([0, 55, 0], [22, 68, 4], S); w.fill([1, 65, 1], [4, 67, 3], "air"); for (let i = 0; i < 6; i++) w.fill([5 + i, 64 - i, 2], [5 + i, 66 - i, 2], "air"); w.fill([11, 59, 1], [16, 62, 3], "air"); }, start: [2.5, 65, 2.5]
}, async ({ go }) => { await go(15, 59, 2); await go(2, 65, 2); }));

test("down a ladder from its top, and up again", async () => course({
  build: w => { w.fill([0, 64, 0], [8, 64, 4], S); w.fill([5, 65, 0], [10, 71, 4], S); ladder(w, 4, 65, 71, 2); }, start: [8.5, 72, 2.5]
}, async ({ go }) => { await go(1, 65, 2); await go(8, 72, 2); }));

for (const [what, x, z] of [["from the side", 5.5, 8.5], ["along the wall", 5.8, 8.5], ["at an angle", 2.5, 6.5]]) test(`up a ladder on a wall, coming ${what}`, async () => course({
  build: w => { w.fill([0, 64, 0], [12, 64, 12], S); w.fill([6, 65, 0], [9, 70, 6], S); ladder(w, 5, 65, 70, 3); }, start: [x, 65, z]
}, async ({ go }) => { await go(7, 71, 3, 12000); await go(5, 65, 9, 12000); }));

test("round a corner onto a ladder with nothing beside it: a jump, or no way, but no fall", async () => course({
  build: w => { w.fill([6, 66, 7], [8, 66, 9], S); w.fill([6, 67, 7], [6, 69, 7], S); w.fill([3, 62, 5], [5, 62, 7], S); ladder(w, 5, 64, 69, 7); }, start: [7.5, 67, 8.5]
}, async ({ bot, p, go }) => {
  try { await go(3, 63, 5, 15000); } catch (e) { assert.equal(e.name, "NoPath", e.message); assert.ok(bot.entity.position.y > 66.9); }
  assert.deepEqual(p.falls, []); assert.equal(p.void, 0);
}));

test("its walk ends on a ladder over nothing: it holds on, and goes on later", async () => course({
  build: w => { w.fill([5, 64, 0], [12, 70, 4], S); ladder(w, 4, 66, 70, 2); }, start: [8.5, 71, 2.5]
}, async ({ bot, p, go }) => {
  await go(4, 67, 2); await new Promise(r => setTimeout(r, 4000)); assert.ok(bot.entity.position.y > 65.9, `slid down to ${bot.entity.position}`); assert.equal(p.void, 0);
  await go(8, 71, 2); assert.equal(bot.controlState.sneak, false);
}));

test("through a shut hatch over a ladder, both ways", async () => course({
  build: w => { w.fill([0, 64, 0], [8, 64, 4], S); w.fill([0, 69, 0], [8, 69, 4], S); w.fill([5, 65, 2], [5, 69, 2], S); ladder(w, 4, 65, 69, 2); w.set(4, 70, 2, "oak_trapdoor", { facing: "west", half: "bottom", open: false, powered: false, waterlogged: false }); }, start: [1.5, 65, 2.5]
}, async ({ w, go, p }) => { await go(7, 70, 3); assert.ok(p.opened >= 1); assert.ok(await until(() => w.at(4, 70, 2).props.open === false), "the hatch is shut again"); await go(1, 65, 2); }));

const HOUSE = w => { w.fill([0, 64, 0], [14, 64, 4], S); w.fill([7, 65, 0], [7, 67, 4], S); };
test("opens a door when there is no other way, and shuts it behind itself", async () => course({
  build: w => { HOUSE(w); door(w, 7, 65, 2, "east"); }, start: [1.5, 65, 2.5]
}, async ({ w, go, p }) => { await go(12, 65, 2); assert.equal(p.opened, 2); assert.equal(w.at(7, 65, 2).props.open, false); }));
const until = async (yes, ms = 6000) => { for (const t = Date.now(); !yes() && Date.now() - t < ms;) await new Promise(r => setTimeout(r, 50)); return yes(); };
const OPENS = (w, at = [7, 65, 2]) => until(() => w.at(...at).props.open === true, 15000);
for (const [what, stop] of [["stopped", (bot) => bot.pathfinder.setGoal(null)], ["led elsewhere", bot => bot.pathfinder.setGoal(new goals.GoalBlock(2, 65, 1))]])
  test(`a walk that is ${what} at a door it opened: the door is shut all the same`, async () => course({
    build: w => { HOUSE(w); door(w, 7, 65, 2, "east"); }, start: [1.5, 65, 2.5]
  }, async ({ w, bot, go }) => { go(12, 65, 2).catch(() => {}); assert.ok(await OPENS(w)); stop(bot); assert.ok(await until(() => w.at(7, 65, 2).props.open === false), "left open"); await new Promise(r => setTimeout(r, 2500)); assert.equal(w.at(7, 65, 2).props.open, false); }));
test("brought away from a door it opened, it shuts it when it comes by again", async () => course({
  build: w => { HOUSE(w); door(w, 7, 65, 2, "east"); w.fill([0, 64, 20], [4, 64, 24], S); }, start: [1.5, 65, 2.5]
}, async ({ w, bot, p, go }) => {
  go(12, 65, 2).catch(() => {}); assert.ok(await OPENS(w)); bot.pathfinder.setGoal(null); w.teleport(p, new Vec3(2.5, 65, 22.5)); await new Promise(r => setTimeout(r, 1500));
  assert.equal(w.at(7, 65, 2).props.open, true); w.teleport(p, new Vec3(5.5, 65, 2.5)); assert.ok(await until(() => w.at(7, 65, 2).props.open === false));
}));
test("a door isn't shut on somebody who stands in it", async () => course({
  build: w => { HOUSE(w); door(w, 7, 65, 2, "east"); }, start: [1.5, 65, 2.5]
}, async ({ w, bot, go }) => {
  go(12, 65, 2).catch(() => {}); assert.ok(await OPENS(w)); bot.entities[98] = { id: 98, type: "player", name: "player", position: new Vec3(7.5, 65, 2.5) }; bot.pathfinder.setGoal(null);
  await new Promise(r => setTimeout(r, 2500)); assert.equal(w.at(7, 65, 2).props.open, true); delete bot.entities[98]; assert.ok(await until(() => w.at(7, 65, 2).props.open === false));
}));
test("walks through an open door without touching it", async () => course({
  build: w => { HOUSE(w); door(w, 7, 65, 2, "west", true); }, start: [1.5, 65, 2.5]
}, async ({ go, p }) => { await go(12, 65, 2); assert.equal(p.opened, 0); }));
test("leaves a shut door alone when there is a way around", async () => course({
  build: w => { HOUSE(w); w.fill([7, 65, 4], [7, 67, 4], "air"); door(w, 7, 65, 1, "east"); }, start: [1.5, 65, 1.5]
}, async ({ go, p }) => { await go(12, 65, 1); assert.equal(p.opened, 0); }));
test("an iron door is a wall", async () => course({
  build: w => { HOUSE(w); door(w, 7, 65, 2, "east", false, "iron_door"); }, start: [1.5, 65, 2.5]
}, short(async ({ go, p }) => { await assert.rejects(go(12, 65, 2), /No path to the goal/); assert.equal(p.opened, 0); })));
test("a gate with an animal beside it stays shut; without one it opens and shuts again", async () => course({
  build: w => { w.fill([0, 64, 0], [14, 64, 4], S); w.fill([7, 65, 0], [7, 65, 4], "oak_fence"); w.set(7, 65, 2, "oak_fence_gate", { facing: "east", in_wall: false, open: false, powered: false }); }, start: [1.5, 65, 2.5]
}, short(async ({ w, bot, go, p }) => {
  bot.entities[99] = { id: 99, type: "animal", name: "cow", position: new Vec3(9.5, 65, 2.5), width: 0.9, height: 1.4 };
  await assert.rejects(go(12, 65, 2), /No path to the goal/); assert.equal(p.opened, 0);
  delete bot.entities[99]; bot.entity.position.x += 0; await go(12, 65, 3 - 0); assert.equal(p.opened, 2); assert.equal(w.at(7, 65, 2).props.open, false);
})));

test("swims across, and up from the bottom", async () => course({
  build: w => { w.fill([0, 58, 0], [18, 64, 4], S); w.fill([4, 59, 0], [12, 64, 4], "water"); }, start: [1.5, 65, 2.5]
}, async ({ w, bot, p, go }) => { await go(16, 65, 2); w.teleport(p, new Vec3(8.5, 59, 2.5)); await new Promise(r => setTimeout(r, 300)); await go(1, 65, 2); }));
test("dives through a flooded passage", async () => course({
  build: w => { w.fill([0, 58, 0], [20, 68, 4], S); w.fill([1, 65, 1], [3, 67, 3], "air"); w.fill([4, 61, 2], [4, 67, 2], "air"); w.fill([4, 61, 2], [4, 64, 2], "water"); w.fill([5, 61, 2], [9, 62, 2], "water"); w.fill([10, 61, 2], [10, 67, 2], "air"); w.fill([10, 61, 2], [10, 64, 2], "water"); w.fill([11, 65, 1], [16, 67, 3], "air"); }, start: [1.5, 65, 2.5]
}, async ({ go }) => { await go(15, 65, 2); }));

for (const [what, fill] of [["flooded", "water"], ["dry", "air"]]) test(`along the bottom of deep water into a ${what} passage`, async () => course({
  build: w => { w.fill([0, 58, 0], [20, 70, 6], S); w.fill([2, 60, 1], [12, 64, 5], "water"); w.fill([13, 60, 3], [18, 61, 3], fill); }, start: [3.5, 60, 3.5]
}, async ({ go, bot }) => { let stuck = 0; bot.on("path_reset", why => { if (why === "stuck") stuck++; }); await go(17, 60, 3); assert.equal(stuck, 0); }));

// Counts the bot's air as the game does: 15 seconds under water, 20 steps, and back in a moment above it.
function lungs(w, bot, level = 20) {
  const l = { level, lowest: level, longest: 0, under: 0 }; let run = 0;
  bot.on("physicsTick", () => {
    const p = bot.entity.position, wet = /water|kelp|seagrass/.test(w.at(Math.floor(p.x), Math.floor(p.y + 1.62), Math.floor(p.z)).name);
    if (wet) { run++; l.under++; l.longest = Math.max(l.longest, run); } else run = 0;
    l.level = wet ? l.level - 1 / 15 : Math.min(20, l.level + 0.27); l.lowest = Math.min(l.lowest, l.level); bot.oxygenLevel = Math.round(l.level);
  });
  return l;
}
test("swims over a lake full of kelp instead of diving into it", async () => course({
  build: w => { w.fill([-4, 54, -10], [40, 64, 12], S); w.fill([3, 57, -8], [32, 64, 10], "water"); for (let x = 3; x <= 32; x++) for (let z = -8; z <= 10; z++) if ((x * 7 + z * 5) % 11 < 4) { const top = 64 - (x * 3 + z) % 3; w.fill([x, 57, z], [x, top, z], "kelp_plant"); w.set(x, top, z, "kelp"); } else if ((x + z) % 5 === 0) w.set(x, 57, z, "seagrass"); }, start: [0.5, 65, 0.5], rules: m => { m.liquidCost = 3; m.maxDropDown = 3; }
}, async ({ w, bot, go }) => { const l = lungs(w, bot); await go(35, 65, 0, 40000); assert.ok(l.longest < 20, `${l.longest} ticks under water`); }));

test("a flooded tunnel longer than its breath is no way", async () => course({
  build: w => { w.fill([-4, 58, -2], [40, 66, 4], S); w.fill([0, 63, 1], [2, 64, 1], "air"); w.fill([2, 61, 1], [2, 62, 1], "water"); w.fill([2, 60, 1], [34, 60, 1], "water"); w.fill([2, 61, 1], [34, 61, 1], "water"); w.fill([34, 61, 1], [34, 62, 1], "water"); w.fill([34, 63, 1], [38, 64, 1], "air"); }, start: [0.5, 63, 1.5]
}, async ({ go, bot }) => { await assert.rejects(go(37, 63, 1), /No path to the goal/); assert.ok(bot.entity.position.y > 60.5); }));

test("short of air it comes up first, and then goes on", async () => course({
  build: w => { w.fill([-2, 54, -4], [40, 64, 6], S); w.fill([0, 57, -2], [36, 64, 4], "water"); }, start: [2.5, 57, 1.5]
}, async ({ w, bot, go }) => { const l = lungs(w, bot, 9); await go(33, 57, 1, 40000); assert.ok(l.lowest > 3, `down to ${l.lowest}`);
  // Less air than the way was planned with: it breaks off.
  let up = false; const n = ways.stats.cameUp, t = setInterval(() => { const { y } = bot.entity.position; up ||= y > 63; if (!up || y > 60) return; clearInterval(t); l.lowest = l.level = 6; }, 10);
  try { await go(20, 57, 1, 40000); } finally { clearInterval(t); } assert.ok(ways.stats.cameUp > n); assert.ok(l.lowest > 1, `down to ${l.lowest}`); }));

const HOLES = {
  "straight up": { build: w => w.fill([4, 52, 4], [4, 64, 4], "water") },
  "kelp in it": { build: w => { w.fill([4, 52, 4], [5, 64, 4], "water"); w.fill([4, 52, 4], [4, 63, 4], "kelp_plant"); } },
  "only out at the side": { build: w => { w.fill([4, 52, 4], [4, 57, 4], "water"); w.fill([5, 56, 4], [8, 57, 4], "water"); w.fill([9, 52, 4], [9, 64, 4], "water"); } },
  "bubbles that pull down beside it": { build: w => { w.set(4, 51, 4, "magma_block"); w.fill([4, 52, 4], [4, 64, 4], "bubble_column", { drag: true }); w.fill([5, 52, 4], [5, 64, 4], "water"); } }
};
for (const [what, { build }] of Object.entries(HOLES)) test(`gets out of a narrow flooded hole: ${what}`, async () => course({
  build: w => { w.fill([-6, 48, -6], [24, 64, 16], S); build(w); }, start: [4.5, 52, 4.5]
}, async ({ w, bot, go }) => { const l = lungs(w, bot); await go(18, 65, 8); assert.ok(l.lowest > 5, `down to ${l.lowest}`); }));
test("coming up for air beside a roof, against a current: it isn't pushed back under it", async () => course({
  build: w => { w.fill([-6, 48, -6], [24, 70, 16], S); w.fill([0, 55, 4], [2, 60, 6], "water"); w.fill([0, 61, 4], [2, 63, 6], "air"); for (let i = 0; i < 6; i++) w.fill([3 + i, 55, 5], [3 + i, 56, 5], "water", { level: 7 - i }); w.fill([9, 55, 5], [9, 60, 5], "water"); w.fill([9, 61, 5], [13, 63, 6], "air"); }, start: [1.5, 60, 5.5]
}, async ({ w, bot, go }) => { const l = lungs(w, bot, 11); await go(12, 61, 5); assert.ok(l.lowest > 0, `down to ${l.lowest}`); }));
test("no way out of a flooded hole: it comes up all the same before it says so", async () => course({
  build: w => { w.fill([-6, 48, -6], [24, 64, 16], S); w.fill([4, 52, 4], [4, 61, 4], "water"); w.fill([4, 62, 4], [4, 64, 4], "air"); }, start: [4.5, 52, 4.5]
}, async ({ bot }) => { await bot.pathfinder.goto(new goals.GoalBlock(18, 65, 8)).catch(e => assert.match(e.message, /No path/)); assert.ok(bot.entity.position.y > 60, `at ${bot.entity.position.y}`); }));

const VINE = { east: false, west: false, north: false, south: false, up: false };
for (const [what, side, more] of [["on a wall", "east", w => w.fill([5, 65, 4], [5, 71, 4], S)], ["hanging free", "east", () => {}], ["hanging free, on the far side", "west", () => {}], ["with leaves behind only the upper half", "east", w => w.fill([5, 69, 3], [7, 71, 5], "oak_leaves")]])
  test(`climbs vines ${what}`, async () => course({
    build: w => { w.fill([-4, 64, -4], [14, 64, 10], S); w.fill([5, 72, 2], [12, 72, 6], S); w.fill([4, 65, 4], [4, 72, 4], "vine", { ...VINE, [side]: true }); more(w); }, start: [1.5, 65, 4.5]
  }, async ({ bot, go }) => { await go(9, 73, 4, 15000); assert.equal(bot.torikWalking.failed.size, 0); }));

test("lifted out by somebody else on its way down, it plans anew", async () => course({
  build: w => { w.fill([-2, 54, -4], [20, 64, 6], S); w.fill([0, 57, -2], [16, 64, 4], "water"); }, start: [2.5, 64, 1.5]
}, async ({ bot, go }) => {
  let done = 0, resets = 0; bot.on("path_reset", () => resets++);
  const t = setInterval(() => { if (done || bot.entity.position.y > 61) return; done = 1; bot.torikHold = true; bot.clearControlStates(); bot.setControlState("jump", true); setTimeout(() => { bot.setControlState("jump", false); bot.torikHold = null; }, 1500); }, 20);
  try { await go(13, 57, 1); } finally { clearInterval(t); } assert.equal(done, 1); assert.ok(resets < 6, `${resets} resets`);
}));

test("snow too deep to jump onto from below is no step up; less of it is", async () => course({
  build: w => { w.fill([0, 64, 0], [16, 64, 6], S); w.fill([6, 65, 0], [16, 65, 6], S); w.fill([6, 66, 0], [9, 66, 5], "snow", { layers: 6 }); w.fill([6, 66, 6], [9, 66, 6], "snow", { layers: 2 }); }, start: [1.5, 65, 1.5]
}, async ({ go, bot }) => { let stuck = 0; bot.on("path_reset", why => { if (why === "stuck") stuck++; }); await go(13, 66, 1); assert.equal(stuck, 0); }));
test("under a low roof it goes around snow it would have to jump onto", async () => course({
  build: w => { w.fill([0, 64, 0], [16, 64, 6], S); w.fill([6, 65, 0], [9, 65, 5], "snow", { layers: 7 }); w.fill([4, 67, 0], [11, 67, 5], S); }, start: [1.5, 65, 1.5]
}, async ({ go, bot }) => { let stuck = 0; bot.on("path_reset", why => { if (why === "stuck") stuck++; }); await go(13, 65, 1); assert.equal(stuck, 0); }));

test("drops three blocks when nothing else leads there, but not into a pit it can't leave", async () => course({
  build: w => { w.fill([0, 64, -6], [20, 64, 24], S); w.fill([0, 65, 0], [6, 67, 4], S); w.fill([2, 60, 14], [8, 64, 20], S); w.fill([3, 62, 15], [7, 64, 19], "air"); }, start: [3.5, 68, 2.5]
}, async ({ go }) => { await go(12, 65, 2); await assert.rejects(go(5, 62, 17), /No path to the goal/); }));
test("jumps a gap of one block, also over nothing, but not one of three", async () => course({
  build: w => { w.fill([0, 64, 0], [5, 64, 2], S); w.fill([7, 64, 0], [12, 64, 2], S); w.fill([16, 64, 0], [20, 64, 2], S); }, start: [1.5, 65, 1.5]
}, short(async ({ go }) => { await go(11, 65, 1); await go(1, 65, 1); await assert.rejects(go(18, 65, 1), /No path to the goal/); })));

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
}, async ({ go }) => { switches.on.ways = false; try { await assert.rejects(go(1, 65, 2, 8000), /No path to the goal/); } finally { switches.on.ways = true; } }));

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
