"use strict";
// Every bot's walking (src/bot/walking.js), with real bots on a small server that takes back moves
// into blocks and refuses blocks where somebody stands.
const test = require("node:test"), assert = require("node:assert");
const { createWorld, everydayRules, Vec3, goals, Movements } = require("./support/walk-world");
const walking = require("../src/bot/walking"), resets = require("../src/bot/route-resets"), switches = require("../src/utils/core-switches");
const STONE = "stone";
function digger(bot, dig = false) {
  const m = new Movements(bot); m.canDig = dig; m.allow1by1towers = true; m.allowParkour = false; m.maxDropDown = 3; m.placeCost = 4;
  m.scafoldingBlocks = [bot.registry.itemsByName.cobblestone.id]; return m;
}
async function course({ build, start, items = [], rules = everydayRules, onPlace, old = false, middle, size = 3 }, run) {
  const w = await createWorld({ build, onPlace, middle, size });
  try {
    const bot = await w.join("walker", new Vec3(...start), { items, prepare: b => { resets.install(b); if (!old) walking.install(b); } });
    bot.pathfinder.setMovements(rules(bot));
    const p = w.players.get("walker"), go = (goal, ms = 20000) => { let t; return Promise.race([bot.pathfinder.goto(goal), new Promise((_, no) => { t = setTimeout(() => no(new Error("too long")), ms); })]).finally(() => clearTimeout(t)); };
    await run({ w, bot, p, go });
  } finally { w.close(); }
}
const at = (bot, x, y, z) => { const p = bot.entity.position; assert.ok(Math.abs(p.x - x - 0.5) < 0.9 && Math.abs(p.z - z - 0.5) < 0.9 && Math.abs(p.y - y) < 0.6, `at ${p}, not ${x}, ${y}, ${z}`); };

test("builds itself straight up and none of its blocks is refused", async () => course({
  build: w => { w.fill([0, 64, 0], [14, 64, 8], STONE); w.fill([8, 65, 3], [9, 69, 5], STONE); }, start: [1.5, 65, 4.5], items: [[36, "cobblestone", 64]], rules: digger
}, async ({ bot, p, go }) => { await go(new goals.GoalBlock(8, 70, 4)); at(bot, 8, 70, 4); assert.equal(p.refused, 0); }));

test("doesn't fall when a block it bridges with is refused, and goes around the place", async () => course({
  build: w => { w.fill([0, 64, 0], [5, 64, 5], STONE); w.fill([8, 64, 0], [12, 64, 5], STONE); }, start: [1.5, 65, 2.5], items: [[36, "cobblestone", 64]], rules: digger, onPlace: (x, y, z) => z !== 2
}, async ({ bot, p, go }) => { await go(new goals.GoalBlock(11, 65, 2)); at(bot, 11, 65, 2); assert.equal(p.void, 0); assert.ok(p.refused >= 1 && p.refused <= 4, `refused ${p.refused}`); }));

test("leaning over an edge as far as it can, it still gets on along the edge", async () => {
  for (const [x, z] of [[6.26, 2.5], [6.24, 2.9], [6.1, 2.9]]) await course({
    build: w => { w.fill([0, 64, 0], [5, 64, 5], STONE); w.fill([8, 64, 0], [12, 64, 5], STONE); }, start: [x, 65, z], items: [[36, "cobblestone", 64]], rules: digger, onPlace: (_x, _y, bz) => bz !== 2
  }, async ({ bot, p, go }) => { await go(new goals.GoalBlock(11, 65, 2)); at(bot, 11, 65, 2); assert.equal(p.void, 0); });
});

test("a step the server keeps taking back is left out, and the bot takes the other way", async () => course({
  build: w => { w.fill([0, 64, 0], [16, 64, 6], STONE); w.fill([7, 65, 0], [7, 67, 6], STONE); w.fill([7, 65, 2], [7, 66, 2], "air"); w.fill([7, 65, 6], [7, 66, 6], "air"); }, start: [1.5, 65, 2.5]
}, async ({ w, bot, p, go }) => {
  const t = setInterval(() => { if (Math.floor(p.pos.x + 0.35) === 7 && Math.floor(p.pos.z) === 2) w.teleport(p, new Vec3(5.8, 65, 2.5)); }, 20);
  try { await go(new goals.GoalBlock(13, 65, 2)); at(bot, 13, 65, 2); } finally { clearInterval(t); }
}));

test("one block below isn't there", async () => course({
  build: w => { w.fill([0, 64, 0], [6, 64, 2], STONE); }, start: [1.5, 65, 1.5]
}, async ({ bot }) => {
  const g = new goals.GoalNear(4, 68, 1, 2.1); bot.pathfinder.setGoal(g);
  bot.entity.position.set(4.5, 65, 1.5);
  assert.equal(g.isEnd(new Vec3(4, 65, 1).offset(0, 1, 0)), false); assert.equal(g.isEnd({ x: 4, y: 66, z: 1, toBreak: [], hash: "4,66,1" }), true);
  assert.equal(bot.pathfinder.goal, g, "the same goal object, plugins compare it"); bot.pathfinder.setGoal(null);
}));

test("places of a half-found route are asked about as whole blocks", () => {
  const Move = require("mineflayer-pathfinder/lib/move"), n = new Move(3, 7, 4, 5, 1); n.x = 3.5; n.y = 7.5; n.z = 4.5;
  const c = walking.cellOf(n); assert.deepEqual([c.x, c.y, c.z, c.hash, c.remainingBlocks], [3, 7, 4, "3,7,4", 5]); assert.equal(walking.cellOf(n), c);
});

test("a route handed out in many halves keeps its places on a ladder", async () => course({
  build: w => { w.fill([0, 64, 0], [8, 64, 4], STONE); w.fill([5, 65, 0], [8, 71, 4], STONE); for (let y = 65; y <= 71; y++) w.set(4, y, 2, "ladder", { facing: "west", waterlogged: false }); }, start: [1.5, 65, 2.5]
}, async ({ bot }) => {
  let halves = 0, last;
  for (const r of bot.pathfinder.getPathFromTo(bot.pathfinder.movements, bot.entity.position, new goals.GoalBlock(7, 72, 2), { tickTimeout: 0.3, timeout: 5000 })) { last = r.result; if (last.status === "partial") halves++; }
  assert.equal(last.status, "success"); assert.ok(halves > 5, `${halves} halves`);
  for (const n of last.path) { const y = +n.hash.split(",")[1]; assert.ok(n.y >= y && n.y <= y + 1, `${n.hash} became ${n.y}`); }
}));

test("a bot pressed against a block stays outside it, near and very far out", () => {
  const AABB = require("prismarine-physics/lib/aabb"); walking.patchBoxes(AABB);
  for (const far of [0, 7, 1234567, 29000000]) for (let i = 0; i < 40; i++) {
    const wall = -2 - i - far, z = wall - 0.3, me = new AABB(-0.3, 0, -0.3, 0.3, 1.8, 0.3).offset(0.5, 64, z), block = new AABB(0, 64, wall, 1, 65, wall + 1);
    const d = block.computeOffsetZ(me, 0.12); assert.ok(d >= 0 && d < 1e-7, `went ${d} into the block at ${wall}`);
    assert.equal(block.computeOffsetX(me, 0.1), 0.1, "and it can slide along it");
  }
});

test("a long way the search can't finish at once is walked in stretches", async () => course({
  build: w => { w.fill([0, 64, 0], [74, 64, 2], STONE); for (let x = 8; x < 70; x += 6) w.fill([x, 65, x % 4 ? 0 : 1], [x, 66, x % 4 ? 1 : 2], STONE); }, start: [1.5, 65, 1.5], middle: [2, 0], size: 4
}, async ({ bot, go }) => {
  // A search that says "out of time" after a hundred places, whatever the machine's speed.
  const AStar = require("mineflayer-pathfinder/lib/astar"), compute = AStar.prototype.compute;
  AStar.prototype.compute = function (...a) { const neighbors = this.movements.getNeighbors; let n = 0; const s = this; this.movements.getNeighbors = function (x) { if (++n > 100) s.timeout = -1; return neighbors.call(this, x); }; try { return compute.apply(this, a); } finally { delete this.movements.getNeighbors; } };
  try { await go(new goals.GoalBlock(72, 65, 1), 40000); at(bot, 72, 65, 1); } finally { AStar.prototype.compute = compute; }
}));

test("no way is still no way, with the pathfinder's own words", async () => course({
  build: w => { w.fill([0, 64, 0], [6, 64, 2], STONE); w.fill([10, 64, 0], [14, 64, 2], STONE); }, start: [1.5, 65, 1.5]
}, async ({ go }) => { await assert.rejects(go(new goals.GoalBlock(12, 65, 1), 8000), /No path to the goal/); }));

test("another goal or none ends the walk at once", async () => course({
  build: w => { w.fill([0, 64, 0], [30, 64, 2], STONE); }, start: [1.5, 65, 1.5]
}, async ({ bot, go }) => {
  const a = go(new goals.GoalBlock(28, 65, 1)); setTimeout(() => bot.pathfinder.setGoal(null), 300);
  await assert.rejects(a, /goal was changed/);
  const b = go(new goals.GoalBlock(28, 65, 1)); b.catch(() => {}); await go(new goals.GoalBlock(5, 65, 1)); await assert.rejects(b, /goal was changed/); at(bot, 5, 65, 1);
}));

test("the setting gives the old walking back", async () => course({
  build: w => { w.fill([0, 64, 0], [14, 64, 8], STONE); w.fill([8, 65, 3], [9, 69, 5], STONE); }, start: [1.5, 65, 4.5], items: [[36, "cobblestone", 64]], rules: digger
}, async ({ go, p }) => {
  switches.on.walking = false;
  try { await assert.rejects(go(new goals.GoalBlock(8, 70, 4), 7000), /too long/); assert.ok(p.refused >= 1); } finally { switches.on.walking = true; }
}));
