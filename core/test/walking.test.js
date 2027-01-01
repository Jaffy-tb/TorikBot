"use strict";
// Every bot's walking (src/bot/walking.js), with real bots on a small server that takes back moves
// into blocks and refuses blocks where somebody stands.
const test = require("node:test"), assert = require("node:assert");
const { createWorld, everydayRules, Vec3, goals, Movements } = require("./support/walk-world");
const walking = require("../src/bot/walking"), leaps = require("../src/bot/leaps"), resets = require("../src/bot/route-resets"), switches = require("../src/utils/core-switches");
switches.on.leaps = true;   // off by default
switches.stop(); switches.start = () => {};   // these tests turn switches themselves; the database, once loaded, would turn them back every 2 s
const STONE = "stone";
function digger(bot, dig = false) {
  const m = new Movements(bot); m.canDig = dig; m.allow1by1towers = true; m.allowParkour = false; m.maxDropDown = 3; m.placeCost = 4;
  m.scafoldingBlocks = [bot.registry.itemsByName.cobblestone.id]; return m;
}
async function course({ build, start, items = [], rules = everydayRules, onPlace, old = false, middle, size = 3, opts }, run) {
  const w = await createWorld({ build, onPlace, middle, size });
  try {
    const bot = await w.join("walker", new Vec3(...start), { items, prepare: b => { resets.install(b); if (!old) walking.install(b, opts); } });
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

// A plateau over water, with stairs down at its far end or without.
const plateau = stairs => w => { w.fill([0, 64, 0], [30, 64, 12], STONE); w.fill([0, 65, 0], [8, 80, 12], STONE); w.fill([9, 65, 0], [30, 66, 12], "water"); if (stairs) for (let i = 0; i < 14; i++) w.fill([9 + i, 65, 12], [9 + i, 80 - i, 12], STONE); };
const divers = bot => { const m = everydayRules(bot); m.maxDropDown = 1; m.infiniteLiquidDropdownDistance = true; return m; };
test("told that it keeps falling off a ledge, it takes the other way down, and with none it doesn't jump", async () => {
  await course({ build: plateau(true), start: [6.5, 81, 6.5], rules: divers }, async ({ bot, go }) => {
    bot.torikWalking.fell({ step: { hash: "9,66,6" }, from: { x: 8, y: 81, z: 6 }, reach: 24 }); let deep = 0, was = 81; bot.on("move", () => { if (bot.entity.onGround || bot.entity.isInWater) { deep = Math.max(deep, was - bot.entity.position.y); was = bot.entity.position.y; } });
    await go(new goals.GoalNear(14, 66, 6, 1), 40000); assert.ok(deep < 4, `dropped ${deep}`);
  });
  await course({ build: plateau(false), start: [6.5, 81, 6.5], rules: divers }, async ({ bot, go }) => {
    bot.torikWalking.fell({ from: { x: 8, y: 81, z: 6 }, reach: 24 }); await assert.rejects(go(new goals.GoalNear(14, 66, 6, 1)), /No path/); assert.equal(bot.entity.position.y, 81);
  });
});
test("a ledge is shut for ten minutes, one step for 45 seconds, and only in its own world", async () => {
  let t = 1e6; await course({ build: plateau(false), start: [6.5, 81, 6.5], rules: divers, opts: { now: () => t } }, async ({ bot }) => {
    const w = bot.torikWalking, drop = { x: 9, y: 66, z: 9, hash: "9,66,9" }, step = { x: 8, y: 81, z: 9, hash: "8,81,9" }, from = { x: 8, y: 81, z: 8 }, open = () => w.without([drop, step], from).map(n => n.hash).join(" ");
    w.fell({ step, from: { x: 8, y: 81, z: 6 }, reach: 6 }); assert.equal(open(), "");
    const d = bot.game.dimension; bot.game.dimension = "other"; assert.equal(open(), "9,66,9"); bot.game.dimension = d;
    assert.equal(w.without([drop], { x: 8, y: 81, z: 20 }).length, 1, "out of reach");
    t += walking.STUCK_MS + 1; assert.equal(open(), "8,81,9"); t += 600000; assert.equal(open(), "9,66,9 8,81,9");
    for (let i = 0; i < 40; i++) w.fell({ from: { x: i * 10, y: 81, z: 0 }, reach: 500 }); assert.equal(w.ledges.length, 20); assert.equal(w.ledges[0].reach, 24);
  });
});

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
  build: w => { w.fill([0, 64, 0], [6, 64, 2], STONE); w.fill([13, 64, 0], [17, 64, 2], STONE); }, start: [1.5, 65, 1.5]
}, async ({ go }) => { await assert.rejects(go(new goals.GoalBlock(15, 65, 1), 8000), /No path to the goal/); }));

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

// rc.144: progress is measured here, and routes start where the bot really is
const pfWorld = async (o, run) => {
  const w = await createWorld({ size: 5, build: o.build });
  try { const bot = await w.join("walker", new Vec3(...o.start), { prepare: b => { resets.install(b); walking.install(b); } }); bot.pathfinder.setMovements(o.rules ? o.rules(bot) : everydayRules(bot)); await run({ w, bot, p: w.players.get("walker") }); } finally { w.close(); }
};
test("a bot that runs while its way is still being looked for isn't called stuck", async () => pfWorld({
  start: [-40.5, 65, 0.5], build: k => { k.fill([-70, 64, -70], [70, 64, 70], "stone"); k.fill([58, 65, -4], [66, 68, 4], "stone"); k.fill([60, 65, -2], [64, 67, 2], "air"); }
}, async ({ bot }) => {
  const why = []; bot.on("path_reset", r => why.push(r)); bot.pathfinder.tickTimeout = 1; bot.pathfinder.thinkTimeout = 7000;
  const t = Date.now(), x = bot.entity.position.x; let looking = 0; bot.on("path_update", r => { if (r.status === "partial") looking = Date.now() - t; });
  await Promise.race([bot.pathfinder.goto(new goals.GoalBlock(62, 65, 0)).catch(() => {}), new Promise(r => setTimeout(r, 6500))]); bot.pathfinder.setGoal(null);
  assert.ok(looking > 4000, `the search was over after ${looking} ms`); assert.ok(bot.entity.position.x > x + 12, "it ran"); assert.deepEqual(why.filter(r => r === "stuck"), []); assert.equal(bot.torikWalking.failed.size, 0);
}));
test("a way planned in the middle of a jump starts where the bot comes down", async () => pfWorld({
  start: [0.5, 65, 0.5], build: k => { k.fill([-8, 64, -8], [20, 64, 8], "stone"); k.fill([1, 65, -8], [9, 66, 8], "stone"); k.set(0, 65, 6, "stone"); }
}, async ({ bot }) => {
  bot.setControlState("jump", true); while (bot.entity.position.y < 66.1) await new Promise(r => bot.once("physicsTick", r)); bot.setControlState("jump", false);
  let result; for (const s of bot.pathfinder.getPathFromTo(bot.pathfinder.movements, bot.entity.position, new goals.GoalBlock(8, 67, 0))) result = s.result;
  const way = result.path.map(n => n.hash); assert.equal(result.status, "success"); assert.ok(way.includes("0,66,6"), way.join(" "));
}));
test("after a block it dug, the steps still lead to the middle of their blocks", async () => pfWorld({
  start: [0.5, 65, 0.5], build: k => { k.fill([-4, 64, -4], [20, 69, 8], "stone"); k.fill([0, 65, 0], [2, 66, 0], "air"); k.fill([5, 65, 0], [5, 66, 5], "air"); k.fill([5, 65, 5], [9, 66, 5], "air"); },
  rules: bot => { const m = everydayRules(bot); m.canDig = true; m.digCost = 1; return m; }
}, async ({ bot, p }) => {
  const why = []; bot.on("path_reset", r => why.push(r)); await bot.pathfinder.goto(new goals.GoalBlock(9, 65, 5)); assert.ok(!why.includes("stuck"), why.join()); assert.ok(walking.stats.middled > 0); assert.equal(p.setbacks, 0);
}));
test("a bot moved away from its route plans anew, and no step is blamed", async () => pfWorld({
  start: [0.5, 65, 0.5], build: k => k.fill([-20, 64, -20], [30, 64, 30], "stone")
}, async ({ w, bot, p }) => {
  const done = bot.pathfinder.goto(new goals.GoalBlock(20, 65, 0)); await new Promise(r => setTimeout(r, 1000)); w.teleport(p, new Vec3(4.5, 65, 20.5)); await done; assert.equal(bot.torikWalking.failed.size, 0); assert.ok(bot.entity.position.x > 19);
}));

// The bot's own physics alone, with a clock of its own: a sneaking bot goes forward from a floor of 3 by 3 blocks,
// with something in every other place around it (or in every one).
function sneaks({ beside, dy = 0, every = false, yaw, on = true, sneak = true, ticks = 160 }) {
  const reg = require("prismarine-registry")("26.1"), Block = require("prismarine-block")(reg), { Physics, PlayerState } = require("prismarine-physics"), made = {};
  const nameAt = (x, y, z) => { const out = Math.max(-x, x - 2, -z, z - 2); return out <= 0 ? y === 64 ? STONE : "air" : out === 1 && beside && y === 64 + dy && (every || (x + z) % 2) ? beside : "air"; };
  const world = { getBlock: p => { const [x, y, z] = [p.x, p.y, p.z].map(Math.floor), n = nameAt(x, y, z), b = Object.create(made[n] ||= Block.fromStateId(reg.blocksByName[n].defaultState, 0)); b.position = new Vec3(x, y, z); return b; } };
  const physics = Physics(reg, world), controlState = { forward: true, back: false, left: false, right: false, jump: false, sprint: false, sneak };
  const bot = { registry: reg, version: "26.1", entity: { position: new Vec3(1.5, 65, 1.5), velocity: new Vec3(0, 0, 0), onGround: true, yaw, pitch: 0, effects: {}, attributes: {} }, inventory: { slots: [] }, jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0, controlState };
  if (on) assert.equal(walking.patchSneaking(physics), true);
  for (let i = 0; i < ticks && bot.entity.position.y > 45; i++) physics.simulatePlayer(new PlayerState(bot, controlState), world).apply(bot);
  return bot.entity.position;
}
const YAWS = [0, 0.4, Math.PI / 4, 1.3, Math.PI / 2, 2.2, Math.PI, 4, 5.5];
test("sneaking holds a bot at an edge whatever stands beside it, as in the game", () => {
  let slipped = 0;
  for (const beside of ["chest", "stone_brick_wall", "iron_bars", "brewing_stand", "end_rod", null]) for (const yaw of YAWS) {
    const p = sneaks({ beside, yaw }); assert.ok(p.y >= 64.4, `${beside}, ${yaw}: at ${p}`);
    if (beside && sneaks({ beside, yaw, on: false }).y < 60) slipped++;
  }
  assert.ok(slipped > 20, `the physics as they are: only ${slipped} slipped off`);
});
test("sneaking, it still gets down onto a slab, and off an edge when it doesn't sneak", () => {
  for (const yaw of YAWS) {
    const p = sneaks({ beside: "smooth_stone_slab", every: true, yaw, ticks: 60 }); assert.ok(Math.abs(p.y - 64.5) < 0.01, `slab: at ${p}`);
    assert.ok(sneaks({ yaw, sneak: false, beside: "chest", dy: -9, ticks: 100 }).y < 60);
  }
});
test("with the walking fixes switched off the physics are left alone", () => {
  switches.on.walking = false; try { assert.ok(YAWS.some(yaw => sneaks({ beside: "chest", yaw }).y < 60)); } finally { switches.on.walking = true; }
});
test("a real bot that sneaks towards an edge beside a chest stays up, whoever presses the keys", async () => course({
  build: w => { w.fill([0, 64, 0], [4, 64, 4], STONE); w.set(5, 64, 1, "chest"); w.set(5, 64, 3, "chest"); w.set(5, 64, 2, "ladder", { facing: "east" }); }, start: [3.5, 65, 1.5]
}, async ({ bot, p }) => {
  for (const z of [1.5, 2.5, 3.5]) {
    await bot.look(-Math.PI / 2, 0, true); bot.setControlState("sneak", true); bot.setControlState("forward", true); await new Promise(r => setTimeout(r, 2500));
    assert.ok(bot.entity.position.y >= 64.8, `fell, now at ${bot.entity.position}`);
    bot.clearControlStates(); bot.entity.position.x = 3.5; bot.entity.position.z = Math.min(3.5, z + 1);
    await new Promise(r => setTimeout(r, 300));
  }
  assert.equal(p.void, 0);
}));

// Single blocks high up that touch at their corners only, some a step higher, with a lantern or a wall beside them: the
// walk ends, or its goal changes, in every moment there is. Whatever the bot was doing just then, it stays up.
const stones = w => {
  for (let i = 0; i <= 14; i++) { const y = 64 + [0, 0, 1, 1, 0, -1, -1, 0][i % 8]; w.set(i, y, i, STONE); if (i % 3 === 1) w.set(i + 1, y, i, i % 2 ? "lantern" : "stone_brick_wall"); }
  w.fill([-2, 64, -2], [0, 64, 0], STONE); w.fill([14, 63, 14], [16, 63, 16], STONE);
};
const onFoot = bot => { const m = everydayRules(bot); m.canDig = false; m.allowParkour = false; m.maxDropDown = 3; m.scafoldingBlocks = []; return m; };
async function stopsAnywhere({ change, ticks }) {
  await course({ build: stones, start: [-0.5, 65, -0.5], rules: onFoot }, async ({ bot, p }) => {
    const wait = n => new Promise(r => { const f = () => { if (--n <= 0) { bot.off("physicsTick", f); r(); } }; bot.on("physicsTick", f); });
    let far = true, turns = 0; bot.on("error", () => {});
    for (const n of ticks) {
      const goal = () => far ? new goals.GoalBlock(15, 64, 15) : new goals.GoalBlock(-1, 65, -1);
      if (bot.pathfinder.goal === null && goal().isEnd(bot.entity.position.floored())) far = !far;
      bot.pathfinder.setGoal(goal()); await wait(n);
      if (change) { far = !far; bot.pathfinder.setGoal(goal()); await wait(3); }
      bot.pathfinder.setGoal(null); await wait(n % 4 ? 1 : 12); turns++;
      assert.ok(bot.entity.position.y > 62, `fell at ${bot.entity.position} after a walk of ${n} ticks (walk ${turns})`);
    }
    await wait(20); assert.equal(p.void, 0); assert.ok(bot.entity.position.y > 62); assert.equal(bot.controlState.sneak, false);
  });
}
const span = (a, b) => Array.from({ length: b - a }, (_, i) => a + i * 7 % (b - a));
test("a walk that ends in any moment leaves the bot standing, also on single blocks high up", async () => {
  await Promise.all([stopsAnywhere({ ticks: span(4, 30) }), stopsAnywhere({ ticks: span(17, 43) }), stopsAnywhere({ ticks: span(4, 30), change: true }), stopsAnywhere({ ticks: span(17, 43), change: true })]);
});
test("a bot that runs over an edge without a floor in reach is put back in the same moment", async () => course({
  build: w => { w.fill([0, 64, 0], [4, 64, 4], STONE); w.fill([0, 64, 5], [30, 64, 5], STONE); }, start: [2.5, 65, 2.5], rules: onFoot
}, async ({ bot, p, go }) => {
  bot.pathfinder.setGoal(new goals.GoalBlock(29, 65, 5)); await new Promise(r => setTimeout(r, 200));
  for (let i = 0; i < 6; i++) { bot.entity.position.x = 4.9; bot.entity.position.z = 2.5; bot.entity.velocity.x = 0; await new Promise(r => bot.once("move", r)); bot.entity.velocity.x = 0.45; await new Promise(r => setTimeout(r, 150)); assert.ok(bot.entity.position.y > 64.8, `fell, now at ${bot.entity.position}`); }
  await go(new goals.GoalBlock(29, 65, 5)); assert.equal(p.void, 0);
}));
test("the hourly log line has what was counted since the last one, no places, and nothing when nothing happened", () => {
  walking.hourText(); assert.equal(walking.hourText(), "");
  walking.stats.caught += 2; walking.stats.edges += 5; walking.stats.wentOn += 9; leaps.stats.landed += 3;
  assert.equal(walking.hourText(), "Walking near edges in the last hour: 5 sneaked up to an edge, 2 steps over an edge taken back, 3 longer jumps landed"); assert.equal(walking.hourText(), "");
});
test("no way: while it thinks it never walks without a goal, and it goes as near as it can", async () => course({
  build: w => { w.fill([0, 64, 0], [14, 64, 2], STONE); w.fill([26, 64, 0], [30, 64, 2], STONE); }, start: [1.5, 65, 1.5], rules: onFoot
}, async ({ bot, p, go }) => {
  let free = 0; bot.on("physicsTick", () => { if (!bot.pathfinder.goal && bot.controlState.forward) free++; });
  await assert.rejects(go(new goals.GoalBlock(28, 65, 1)), /No path to the goal/); await new Promise(r => setTimeout(r, 5000));
  assert.equal(free, 0); assert.ok(bot.entity.position.x > 13.5, `${bot.entity.position}`); assert.ok(!bot.pathfinder.goal); assert.equal(p.void, 0);
}));
