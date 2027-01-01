"use strict";
// Longer jumps when there is no other way (src/bot/leaps.js): with a run-up, round corners, onto ladders. Under it all is
// the void: a bot that misses is counted.
const test = require("node:test"), assert = require("node:assert");
const { createWorld, everydayRules, Vec3, goals } = require("./support/walk-world");
const walking = require("../src/bot/walking"), resets = require("../src/bot/route-resets"), leaps = require("../src/bot/leaps"), switches = require("../src/utils/core-switches");
switches.on.leaps = true;   // off by default
switches.stop(); switches.start = () => {};   // these tests turn switches themselves; the database, once loaded, would turn them back every 2 s
const S = "stone", nap = ms => new Promise(r => setTimeout(r, ms));
const ladder = (w, x, y1, y2, z, facing = "west") => { for (let y = y1; y <= y2; y++) w.set(x, y, z, "ladder", { facing, waterlogged: false }); };
async function course({ build, s: start, g, no, rules, hurt = 0, home = false }, run) {
  const w = await createWorld({ build, size: 2, hurts: true });
  try {
    const bot = await w.join("walker", new Vec3(...start), { prepare: b => { resets.install(b); walking.install(b, { asksAMinute: 1000 }); } }), p = w.players.get("walker");
    const m = everydayRules(bot); rules?.(m); if (home) bot.torikHome = () => ({ x: g[0], y: g[1], z: g[2] }); bot.pathfinder.setMovements(m);
    const go = async (...to) => { let t, why = null; await Promise.race([bot.pathfinder.goto(new goals.GoalBlock(...to)), new Promise((_, no) => { t = setTimeout(() => no(new Error(`too long, at ${bot.entity.position}`)), 30000); })]).catch(e => { why = e.message; }); clearTimeout(t); return why; };
    const there = (x, y, z) => { const q = bot.entity.position; return Math.hypot(q.x - x - 0.5, q.z - z - 0.5) < 0.95 && Math.abs(q.y - y) < 0.95; };
    if (run) await run({ w, bot, p, go, there });
    else { const why = await go(...g); await nap(300); if (no) { assert.equal(why, "No path to the goal!"); assert.ok(!there(...g)); } else assert.ok(there(...g), `at ${bot.entity.position}: ${why}`); }
    assert.equal(p.void, 0, "it fell"); assert.ok((p.hurt || 0) <= hurt, `hurt ${p.hurt}`); assert.equal(p.setbacks, 0, "nothing taken back");
  } finally { w.close(); }
}
// A gap of n blocks, the far side dy higher; under it the void, or a pit it can stand in.
const gap = (n, dy = 0, more = {}) => ({ build: w => { if (more.pit) w.fill([-1, 58, -1], [14, 58, 3], S); w.fill([0, 64, 0], [5, 64, 2], S); w.fill([6 + n, 64 + dy, 0], [12 + n + (more.wide || 0), 64 + dy, 2 + (more.wide || 0)], S); }, s: [1.5, 65, 1.5], g: [10 + n, 65 + dy, 1], ...more });
const all = { concurrency: 5, timeout: 240000 };
test("over gaps with a run-up", all, async t => { await Promise.all([
  t.test("two blocks", () => course(gap(2))), t.test("three blocks", () => course(gap(3))), t.test("two blocks and one up", () => course(gap(2, 1))), t.test("three blocks and one up", () => course(gap(3, 1))),
t.test("four blocks and one down: no way back, however wide the country there", () => course(gap(4, -1, { wide: 26, no: true }))),
  t.test("four blocks only over a pit it would survive", () => course(gap(4, 0, { pit: true }))), t.test("four blocks over the void: it takes no chance", () => course(gap(4, 0, { no: true }))),
  t.test("five blocks: too far", () => course(gap(5, 0, { no: true }))), t.test("four blocks and one up: too far", () => course(gap(4, 1, { no: true }))),
  t.test("from one single block to the next", () => course({ build: w => { w.fill([0, 64, 0], [2, 64, 4], S); for (const [x, y, z] of [[5, 64, 4], [8, 64, 1], [11, 65, 3]]) w.set(x, y, z, S); w.fill([14, 65, 0], [17, 65, 4], S); }, s: [1.5, 65, 2.5], g: [16, 66, 2] })),
  t.test("over lava", () => course({ build: w => { w.fill([0, 60, -1], [14, 60, 3], S); w.fill([1, 61, 0], [13, 61, 2], "lava"); w.fill([0, 64, 0], [5, 64, 2], S); w.fill([9, 64, 0], [13, 64, 2], S); }, s: [1.5, 65, 1.5], g: [12, 65, 1] })),
  t.test("under a low roof one block, not three", async () => { const low = n => ({ build: w => { w.fill([0, 64, 0], [5, 64, 2], S); w.fill([6 + n, 64, 0], [12, 64, 2], S); w.fill([0, 67, 0], [12, 67, 2], S); }, s: [1.5, 65, 1.5], g: [11, 65, 1], no: n > 1 }); await course(low(1)); await course(low(3)); })
]); });
test("round a corner and onto ladders", all, async t => { await Promise.all([
  t.test("round a wall", () => course({ build: w => { w.fill([0, 64, 2], [4, 64, 2], S); w.fill([5, 60, 0], [5, 70, 2], S); w.fill([5, 64, 5], [9, 64, 6], S); w.fill([0, 65, 3], [3, 70, 3], S); }, s: [1.5, 65, 2.5], g: [8, 65, 5] })),
  t.test("round the end of a wall to its other side", () => course({ build: w => { w.fill([0, 64, 0], [4, 64, 0], S); w.fill([5, 60, -3], [5, 70, 0], S); w.fill([6, 64, -1], [10, 64, 0], S); }, s: [1.5, 65, 0.5], g: [9, 65, 0] })),
  t.test("onto a ladder across a gap, and up", () => course({ home: true, build: w => { w.fill([0, 64, 0], [4, 64, 4], S); w.fill([8, 58, 0], [12, 71, 4], S); w.fill([8, 71, 0], [31, 71, 28], S); ladder(w, 7, 60, 71, 2); }, s: [1.5, 65, 2.5], g: [10, 72, 2] })),
  t.test("onto a ladder beside its way, which it could slide past", () => course({ home: true, build: w => { w.fill([0, 64, 0], [4, 64, 4], S); w.fill([6, 58, 6], [12, 71, 9], S); w.fill([6, 71, 6], [31, 71, 30], S); ladder(w, 7, 63, 71, 5, "north"); }, s: [1.5, 65, 2.5], g: [9, 72, 8] })),
  t.test("onto a ladder that starts a block too high", () => course({ build: w => { w.fill([0, 64, 0], [4, 64, 4], S); w.fill([5, 64, 0], [9, 71, 4], S); ladder(w, 4, 66, 71, 2); }, s: [1.5, 65, 2.5], g: [8, 72, 2] })),
  t.test("onto vines", () => course({ build: w => { w.fill([0, 64, 0], [4, 64, 4], S); w.fill([7, 58, 0], [12, 71, 4], S); for (let y = 60; y <= 71; y++) w.set(6, y, 2, "vine", { east: true, north: false, south: false, west: false, up: false }); }, s: [1.5, 65, 2.5], g: [10, 72, 2] }))
]); });
test("a way without jumps is taken, however much longer", all, () => course({ build: w => { gap(2).build(w); w.fill([0, 64, 3], [0, 64, 20], S); w.fill([0, 64, 20], [14, 64, 20], S); w.fill([14, 64, 3], [14, 64, 20], S); }, s: [4.5, 65, 1.5] }, async ({ go, there }) => { const j = leaps.stats.jumped; assert.equal(await go(9, 65, 1), null); assert.ok(there(9, 65, 1)); assert.equal(leaps.stats.jumped, j); }));
test("no jumps down to where it can't get back from, through a wall, or when hungry or switched off", all, async () => {
  await course(gap(4, -1, { no: true }));
  await course({ build: w => { w.fill([0, 64, 0], [14, 64, 2], S); w.fill([6, 64, -9], [6, 67, 11], "glass"); }, s: [1.5, 65, 1.5], g: [12, 65, 1], no: true });
  await course(gap(2), async ({ bot, go, there }) => {
    bot.food = 6; assert.ok(await go(12, 65, 1)); bot.food = 20;
    switches.on.leaps = false; try { assert.ok(await go(11, 65, 1)); assert.ok(!there(11, 65, 1)); } finally { switches.on.leaps = true; }
    assert.equal(await go(10, 65, 1), null); assert.ok(there(10, 65, 1));
  });
});
// Bots jumped onto the roof of a building that is a keep-out zone, and no walk led down from there.
const zone = inside => m => m.exclusionAreasStep.push(b => b.position && inside(b.position) ? 60 : 0);
test("a longer jump is no way into a keep-out zone, but one out of it", all, async t => { await Promise.all([
  t.test("the zone begins where it would land", () => course({ ...gap(2), rules: zone(p => p.x >= 8), no: true })),
  t.test("the zone begins behind it", () => course({ ...gap(2), rules: zone(p => p.x >= 10), no: true })),
  t.test("out of it", () => course({ ...gap(2, 0, { wide: 12 }), rules: zone(p => p.x <= 5) })),
  t.test("from outside a zone stays shut, also by the ground", () => course({ build: w => w.fill([0, 64, 0], [14, 64, 2], S), s: [1.5, 65, 1.5], g: [12, 65, 1], rules: zone(p => p.x >= 8), no: true }))
]); });
// A roof or a pillar n blocks over the ground.
const roof = (n, more = {}) => ({ build: w => { w.fill([-16, 64, -16], [20, 64, 20], S); w.fill([0, 64 + n, 0], [3, 64 + n, 3], S); }, s: [1.5, 65 + n, 1.5], g: [10, 65, 1], ...more });
test("a bot that is stuck up somewhere gets down by itself", all, async t => { await Promise.all([
  t.test("over the roof of a keep-out zone to the stairs at its other end", () => course({ build: w => { w.fill([-4, 64, -4], [30, 64, 7], S); w.fill([0, 70, 0], [16, 70, 3], S); for (let i = 1; i < 6; i++) w.fill([16 + i, 70 - i, 0], [16 + i, 70 - i, 3], S); }, s: [1.5, 71, 1.5], g: [-2, 65, 1], rules: zone(p => p.x >= 0 && p.x <= 16 && p.y >= 66) })),
  t.test("a roof three blocks up in a keep-out zone", () => course(roof(3, { rules: zone(p => p.y >= 66) }))),
  t.test("a roof five blocks up in a keep-out zone", () => course(roof(5, { rules: zone(p => p.y >= 66), hurt: 2 }))),
  t.test("seven blocks up, no zone", () => course(roof(7, { hurt: 4 }))),
  t.test("nine blocks up: too far", () => course(roof(9, { no: true }))),
  t.test("not with little health", () => course(roof(6), async ({ bot, go }) => { bot.health = 8; assert.ok(await go(10, 65, 1)); assert.ok(bot.entity.position.y > 70); })),
  t.test("not into a pit", () => course({ build: w => { w.fill([-4, 64, -4], [7, 64, 7], S); w.fill([-4, 65, -4], [7, 72, 7], "glass"); for (let y = 65; y <= 72; y++) w.fill([-3, y, -3], [6, y, 6], "air"); w.fill([0, 69, 0], [3, 69, 3], S); }, s: [1.5, 70, 1.5] }, async ({ bot, go }) => { await go(20, 65, 1); assert.ok(bot.entity.position.y > 69.5); }))
]); });
test("a walk broken off or led elsewhere in the middle of a jump: it lands all the same", all, async () => {
  for (const [after, stop] of [[1, b => b.pathfinder.setGoal(null)], [5, b => b.pathfinder.stop()], [8, b => b.clearControlStates()], [3, b => b.pathfinder.setGoal(new goals.GoalBlock(1, 65, 1))]]) await course(gap(3), async ({ bot, go }) => {
    let from = leaps.stats.jumped, left = -1; const tick = () => { if (left < 0 && leaps.stats.jumped > from) left = after; if (left >= 0 && left-- === 0) { bot.removeListener("physicsTick", tick); stop(bot); } };
    bot.on("physicsTick", tick); await go(12, 65, 1); await nap(1500); assert.ok(bot.entity.onGround && bot.entity.position.y > 64.9, `${bot.entity.position}`);
  });
});
