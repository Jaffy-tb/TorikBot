// Getting to ore quickly, and away from places where there is nothing to get.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Vec3 } = require("vec3");
const { createWorld } = require("./support/server");
const { loadPlugin, until } = require("./support/plugin");
const T = { timeout: 90000 }, PICK = [[36, "diamond_pickaxe"]];
const run = async (world, cfg) => { const w = await createWorld(world), p = loadPlugin({ jobs: { 1: cfg }, running: { 1: true } }); p.join(w.bot); return { w, p, end: async () => { await p.close(); w.close(); } }; };

test("goes straight down to ore below, never onto lava or into a cave", T, async () => {
  const { w, end } = await run({ items: PICK, build: ({ fill, set }) => { set(9, 43, 8, "diamond_ore"); fill([6, 50, 6], [10, 53, 10], "air"); fill([6, 49, 6], [10, 49, 10], "lava"); } }, { resources: ["diamond"], homeCommand: "/home", dropUnwanted: "off" });
  let low = 20, hot = false, fastest = 0; const t = setInterval(() => { low = Math.min(low, w.bot.health); hot ||= w.bot.entity.isInLava; fastest = Math.min(fastest, w.bot.entity.velocity.y); }, 50);
  await until(() => w.log.broken.includes("diamond_ore"), 70000, "the ore"); clearInterval(t);
  assert.equal(hot, false); assert.equal(low, 20); assert.ok(fastest > -0.75, `fell no more than three blocks (${fastest})`); await end();
});
test("takes stairs when it may have to walk back up", T, async () => {
  const { w, p, end } = await run({ items: PICK, build: ({ set }) => set(24, 57, 8, "diamond_ore") }, { resources: ["diamond"], homeMethod: "walk", dropUnwanted: "off" });
  await until(() => w.log.broken.includes("diamond_ore"), 40000, "the ore");
  await p.call("POST", "/gathering/1/stop");
  const walk = new w.Movements(w.bot); walk.canDig = false; walk.scafoldingBlocks = []; w.bot.pathfinder.setMovements(walk);
  await w.bot.pathfinder.goto(new w.goals.GoalNear(8, 65, 8, 1)); await end();
});
test("a tunnel stops short of lava and of a drop", T, async () => {
  const { w, end } = await run({ spawn: new Vec3(8, 50, 8), items: PICK, build: ({ fill, set }) => { fill([8, 50, 8], [8, 51, 8], "air"); set(24, 51, 8, "diamond_ore"); fill([12, 50, 7], [13, 51, 9], "lava"); fill([18, 49, 4], [19, 56, 12], "air"); } }, { resources: ["diamond"], homeCommand: "/home", dropUnwanted: "off" });
  let hot = false, fastest = 0; const t = setInterval(() => { hot ||= w.bot.entity.isInLava; fastest = Math.min(fastest, w.bot.entity.velocity.y); }, 50);
  await until(() => w.log.broken.includes("diamond_ore"), 80000, "the ore"); clearInterval(t); assert.equal(hot, false); assert.ok(fastest > -0.75, `no deep fall (${fastest})`); await end();
});
test("a big vein comes before a lone block that is a little closer", T, async () => {
  const { w, end } = await run({ spawn: new Vec3(8, 50, 8), items: PICK, build: ({ fill, set }) => { fill([8, 50, 8], [8, 51, 8], "air"); set(16, 50, 8, "diamond_ore"); fill([-4, 50, 8], [-3, 51, 9], "deepslate_diamond_ore"); } }, { resources: ["diamond"], homeCommand: "/home", dropUnwanted: "off" });
  await until(() => w.log.broken.some(n => /diamond/.test(n)), 40000); assert.ok(w.log.broken.includes("deepslate_diamond_ore")); await end();
});
test("leaves a place without trees within a minute or two, and doesn't teleport all the time", { timeout: 130000 }, async () => {
  const at = []; const { w, end } = await run({ size: 7, rtp: () => { at.push(Date.now()); return at.length % 2 ? new Vec3(50, 65, 50) : new Vec3(-50, 65, -50); } }, { resources: ["wood"], where: "rtp", teleportWaitSeconds: 0 });
  await until(() => at.length >= 2, 120000, "moving on"); assert.ok(at[1] - at[0] >= 60000); await end();
});
// A bare trunk whose lowest log hangs `up` blocks above the ground the bot stands on.
const trunk = async (up, blocks) => {
  const { w, end } = await run({ items: [[36, "diamond_axe"], [37, "cobblestone", blocks]], build: ({ fill }) => fill([11, 65 + up, 8], [11, 67 + up, 8], "spruce_log") }, { resources: ["wood"], where: "here", explore: false });
  await until(() => w.log.broken.filter(n => n === "spruce_log").length === 3, 25000, "the three logs");
  assert.ok((w.log.refused || 0) <= 1, `${w.log.refused} blocks refused`); await end();
};
test("builds itself up to high logs without the server refusing its blocks", T, () => trunk(9, 64));
test("doesn't stop one block below a log that is still out of reach", T, () => trunk(6, 64));
const EMERALD = { resources: ["emerald"], homeCommand: "/home", where: "rtp", biomes: ["mountain"], teleportWaitSeconds: 0 };
test("goes to a mountain with emeralds further off instead of teleporting on", { timeout: 120000 }, async () => {
  let jumps = 0; const { w, end } = await run({ size: 9, items: PICK, rtp: () => { jumps++; return new Vec3(-50, 65, 8); }, build: ({ fill, set }) => { fill([45, 65, 0], [60, 75, 16], "stone"); for (let i = 0; i < 12; i++) set(47 + i, 66, 8, "emerald_ore"); } }, EMERALD);
  await until(() => w.log.broken.includes("emerald_ore"), 90000, "an emerald"); assert.equal(jumps, 1); await end();
});
test("leaves when no emerald is left in sight, and doesn't settle for a mountain without any", { timeout: 170000 }, async () => {
  const at = [], spots = [new Vec3(-150, 65, 8), new Vec3(150, 65, 8), new Vec3(-150, 65, 100)];
  const { w, p, end } = await run({ size: 11, items: PICK, rtp: () => { at.push(Date.now()); return spots[(at.length - 1) % 3]; }, build: ({ set, biome }) => { for (let i = 0; i < 9; i++) set(-148 + i % 3, 65 + Math.floor(i / 3), 10, "emerald_ore"); for (let a = 5; a <= 11; a++) for (let c = -3; c <= 3; c++) biome(a, c, "stony_peaks"); } }, EMERALD);
  await until(() => at.length >= 3, 150000, "the third teleport");
  assert.equal(w.log.broken.filter(n => n === "emerald_ore").length, 9); assert.ok(p.logs.some(l => /no ore in sight/.test(l.text))); assert.ok(at[2] - at[1] < 40000, `${at[2] - at[1]} ms`); await end();
});
test("a walk planned in several goes ends when the bot arrives", T, async () => {
  const w = await createWorld({ size: 3 }), { createLegs } = require("../src/legs"), { createTerrain } = require("../src/terrain"), { createRun } = require("../src/run");
  const legs = createLegs({ bot: w.bot, run: createRun(), cfg: { avoidDanger: false }, goals: w.goals, Movements: w.Movements, terrain: createTerrain(w.bot), foes: { near: [], within: () => [], refresh() {}, follow() {} }, planning: new Set() });
  Object.defineProperty(w.bot.pathfinder, "tickTimeout", { get: () => 0.05, set() {} });   // hardly any time per go
  const late = [];
  for (const [x, z] of [[15, 15], [4, 7], [14, 13], [3, 2], [13, 14], [2, 5], [12, 15], [3, 3]]) { try { await legs.walk(new w.goals.GoalNear(x, 65, z, 1), { ms: 12000, think: 3000 }); } catch (e) { late.push(`${x},${z}: ${e.message}`); } }
  assert.deepEqual(late, []); w.close();
});
