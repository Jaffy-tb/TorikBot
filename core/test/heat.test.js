"use strict";
// Lava on the way (src/bot/heat.js), with real bots on a small server.
const test = require("node:test"), assert = require("node:assert");
const { createWorld, everydayRules, Vec3, goals } = require("./support/walk-world");
const walking = require("../src/bot/walking"), resets = require("../src/bot/route-resets"), switches = require("../src/utils/core-switches");
async function course({ build, start }, run) {
  const w = await createWorld({ size: 2, build: w => { w.fill([-4, 60, -4], [24, 64, 24], "stone"); build(w); } });
  try {
    const bot = await w.join("walker", new Vec3(...start), { prepare: b => { resets.install(b); walking.install(b); } }); bot.pathfinder.setMovements(everydayRules(bot));
    const p = w.players.get("walker"), seen = { touched: 0, last: 0, ticks: 0 };
    bot.on("physicsTick", () => {
      const q = bot.entity.position; let t = false; seen.ticks++;
      for (const x of [-0.3, 0.3]) for (const z of [-0.3, 0.3]) for (const y of [0, 1, 1.8]) { const b = w.at(Math.floor(q.x + x), Math.floor(q.y + y), Math.floor(q.z + z)); if (b.name === "lava" && q.y < Math.floor(q.y + y) + 0.88) t = true; }
      if (t) { seen.touched++; seen.last = seen.ticks; }
    });
    const go = (goal, ms = 20000) => { let t; return Promise.race([bot.pathfinder.goto(goal), new Promise((_, no) => { t = setTimeout(() => no(new Error("too long")), ms); })]).finally(() => clearTimeout(t)); };
    await run({ w, bot, p, go, seen });
  } finally { w.close(); }
}
const at = (bot, x, y, z) => { const p = bot.entity.position; assert.ok(Math.hypot(p.x - x - 0.5, p.z - z - 0.5) < 0.9 && Math.abs(p.y - y) < 0.6, `at ${p}, not ${x}, ${y}, ${z}`); };
const POOL = w => { w.fill([6, 63, 2], [12, 64, 8], "lava"); };

test("doesn't cut a corner with lava in it", async () => course({
  build: w => { for (let i = 0; i < 10; i++) w.set(3 + i, 65, 2 + i, "lava"); w.set(8, 65, 7, "air"); w.set(1, 65, 0, "lava"); }, start: [0.5, 65, 0.5]
}, async ({ bot, go, seen }) => { await go(new goals.GoalBlock(9, 65, 14)); await go(new goals.GoalBlock(14, 65, 1)); at(bot, 14, 65, 1); assert.equal(seen.touched, 0); }));

test("walks out of the middle of a deep lava pool, and on to its goal", async () => course({ build: POOL, start: [0.5, 65, 5.5] }, async ({ w, bot, p, go, seen }) => {
  for (const y of [63, 64.5]) {
    w.teleport(p, new Vec3(9.5, y, 5.5)); await new Promise(r => setTimeout(r, 300)); assert.ok(bot.entity.isInLava);
    const t = seen.ticks; await go(new goals.GoalBlock(18, 65, 5)); at(bot, 18, 65, 5); assert.ok(seen.last - t < 160, `${seen.last - t} ticks in lava`);
  }
}));

test("with only an arm in the lava it doesn't stand still", async () => course({ build: w => w.fill([5, 65, 3], [7, 65, 7], "lava"), start: [0.5, 65, 5.5] }, async ({ w, bot, p, go, seen }) => {
  w.teleport(p, new Vec3(4.84, 65, 5.5)); await new Promise(r => setTimeout(r, 200)); assert.ok(bot.entity.isInLava); assert.equal(Math.floor(bot.entity.position.x), 4);
  const t = seen.ticks; await go(new goals.GoalBlock(12, 65, 5)); at(bot, 12, 65, 5); assert.ok(seen.last - t < 12, `${seen.last - t} ticks in lava`);
}));

test("lava that runs over it on the way: out and around", async () => course({ build: () => {}, start: [0.5, 65, 5.5] }, async ({ w, bot, go, seen }) => {
  let t = 0; const done = go(new goals.GoalBlock(16, 65, 5)), i = setInterval(() => { const q = bot.entity.position; if (q.x < 6) return; clearInterval(i); t = seen.ticks; const x = Math.floor(q.x); w.fill([x - 1, 65, 3], [x + 2, 65, 6], "lava", { level: 2 }); }, 10);
  try { await done; } finally { clearInterval(i); } at(bot, 16, 65, 5); assert.ok(t && seen.touched > 0 && seen.last - t < 80, `${seen.last - t} ticks in lava`);
}));

test("no way out of it: the walk ends as it always did, and off is off", async () => course({ build: w => { w.fill([6, 60, 2], [12, 70, 8], "obsidian"); w.fill([8, 63, 4], [10, 66, 6], "lava"); }, start: [0.5, 65, 5.5] }, async ({ w, bot, p, go }) => {
  w.teleport(p, new Vec3(9.5, 63, 5.5)); await new Promise(r => setTimeout(r, 200)); await go(new goals.GoalBlock(18, 65, 5), 9000).catch(e => assert.match(e.message, /No path|too long/)); assert.ok(bot.entity.position.x < 13);
  switches.on.lava = false;
  try { w.fill([6, 60, 2], [12, 70, 8], "air"); w.fill([6, 60, 2], [12, 62, 8], "stone"); w.fill([6, 63, 2], [12, 64, 8], "lava"); w.teleport(p, new Vec3(9.5, 63, 5.5)); await go(new goals.GoalBlock(18, 65, 5), 5000).catch(() => {}); await new Promise(r => setTimeout(r, 1500)); assert.ok(bot.entity.isInLava, "the old way it stands still in it"); } finally { switches.on.lava = true; }
}));
