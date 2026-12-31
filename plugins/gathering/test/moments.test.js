// Awkward situations, with a real bot on the small server.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Vec3 } = require("vec3");
const { createWorld } = require("./support/server");
const { loadPlugin, until } = require("./support/plugin");
const T = { timeout: 90000 };
const run = async (world, cfg, shared) => { const w = await createWorld(world), p = loadPlugin({ jobs: { 1: { homeCommand: "", ...cfg } }, running: { 1: true }, shared }); p.join(w.bot); return { w, p, end: async () => { await p.close(); w.close(); } }; };

test("in a pocket that can't be opened nothing is thrown away", T, async () => {
  const { w, p, end } = await run({ spawn: new Vec3(8, 55, 8), items: [[36, "iron_pickaxe"], [10, "granite", 64]], build: ({ set, fill }) => { fill([5, 53, 5], [11, 59, 11], "bedrock"); set(8, 55, 8, "air"); set(8, 56, 8, "air"); } }, { resources: ["diamond"], dropUnwanted: "always", explore: false });
  await until(() => p.logs.some(l => /no side is open/.test(l.text)), 15000, "the log line"); await new Promise(r => setTimeout(r, 6000));
  assert.equal(w.log.tossed, 0); assert.equal(p.logs.filter(l => /no side is open/.test(l.text)).length, 1); await end();
});
test("in a narrow tunnel it throws along the tunnel", T, async () => {
  const { w, end } = await run({ spawn: new Vec3(8, 55, 8), items: [[36, "iron_pickaxe"], [10, "granite", 64]], build: ({ fill }) => fill([8, 55, 8], [16, 56, 8], "air") }, { resources: ["diamond"], dropUnwanted: "always", explore: false });
  await until(() => w.log.tossed === 64, 15000); await end();
});
test("comes up for air and gets on land", T, async () => {
  const { w, end } = await run({ spawn: new Vec3(8, 59, 8), build: ({ fill }) => fill([5, 59, 5], [11, 64, 11], "water") }, { resources: ["diamond"], explore: false });
  w.bot.oxygenLevel = 8; const t = setInterval(() => { w.bot.oxygenLevel = /water/.test(w.bot.blockAt(w.bot.entity.position.offset(0, 1.6, 0))?.name) ? 8 : 20; }, 100);
  await until(() => w.bot.entity.position.y >= 64.9 && w.bot.entity.onGround, 25000, "land"); clearInterval(t); await end();
});
test("digs up through a lid of ice when out of air", T, async () => {
  const { w, end } = await run({ spawn: new Vec3(8, 62, 8), items: [[36, "iron_pickaxe"]], build: ({ fill }) => { fill([2, 60, 2], [14, 63, 14], "water"); fill([2, 64, 2], [14, 64, 14], "ice"); } }, { resources: ["diamond"], explore: false });
  const t = setInterval(() => { w.bot.oxygenLevel = /water/.test(w.bot.blockAt(w.bot.entity.position.offset(0, 1.6, 0))?.name) ? 8 : 20; }, 100);
  await until(() => w.log.broken.includes("ice") && w.bot.oxygenLevel === 20, 40000, "air"); clearInterval(t); await end();
});
test("gets down from a tree before anything else", T, async () => {
  const { w, end } = await run({ spawn: new Vec3(8, 74, 8), build: ({ fill }) => { fill([8, 65, 8], [8, 72, 8], "oak_log"); fill([6, 71, 6], [10, 73, 10], "oak_leaves"); fill([8, 65, 8], [8, 72, 8], "oak_log"); } }, { resources: ["diamond"], explore: false });
  await until(() => w.bot.entity.position.y < 66, 45000, "the ground"); await end();
});
test("never opens a block with lava behind it", T, async () => {
  // The straight way to the ore runs through lava; the pool must stay shut.
  const { w, p, end } = await run({ spawn: new Vec3(8, 56, 8), items: [[36, "diamond_pickaxe"]], build: ({ fill, set }) => { fill([8, 56, 8], [8, 57, 8], "air"); fill([11, 54, 6], [12, 59, 10], "lava"); set(17, 56, 8, "diamond_ore"); } }, { resources: ["diamond"], quantity: 1 });
  let burnt = false; const t = setInterval(() => { if (w.bot.entity.isInLava) burnt = true; for (let y = 54; y < 60; y++) for (let z = 6; z < 11; z++) if (w.get(10, y, z) === "air") burnt = `opened 10 ${y} ${z}`; }, 100);
  await until(() => p.stored("gathering_running")[1] === undefined, 80000, "the ore"); clearInterval(t); assert.equal(burnt, false); await end();
});
test("holds still while Combat has the bot, and goes on afterwards", T, async () => {
  const combat = { fighting: false, isFighting: () => combat.fighting, isEscaping: () => false, isFlying: () => false };
  const { w, p, end } = await run({ items: [[36, "iron_pickaxe"]] }, { resources: ["stone"] }, { combat });
  await until(() => w.log.broken.length > 1, 20000); combat.fighting = true; await new Promise(r => setTimeout(r, 1000)); const n = w.log.broken.length;
  await new Promise(r => setTimeout(r, 2000)); assert.equal(w.log.broken.length, n); assert.equal((await p.job()).status, "fighting");
  combat.fighting = false; await until(() => w.log.broken.length > n, 10000); await end();
});
test("when nothing listed exists the job stops and says why", T, async () => {
  const { p, end } = await run({}, { resources: ["moon_cheese"] });
  await until(() => p.stored("gathering_running")[1] === undefined, 8000); assert.ok(p.lines.some(l => /moon_cheese/.test(l.text))); await end();
});
test("random teleports: again after 30 s when refused, never twice within 10 s", T, async () => {
  const times = []; const { w, end } = await run({ size: 7, rtp: () => { times.push(Date.now()); return times.length > 1 ? new Vec3(40, 65, 40) : new Vec3(9, 65, 9); } }, { resources: ["diamond"], where: "rtp", teleportWaitSeconds: 0, explore: false });
  await until(() => times.length === 2, 70000, "a second /rtp"); assert.ok(times[1] - times[0] > 10000); assert.ok(w.log.chat.every(c => c === "/rtp")); await end();
});
test("switching resources takes the old haul home first and throws none of it away", T, async () => {
  const FAR = new Vec3(-40, 65, -40), box = {}; let w;
  const homeDump = { namedChest: () => "dumpchest", autoWhenFull: () => false, chestsNear: bot => FAR.distanceTo(bot.entity.position) <= 20 ? [FAR] : [], dumpHere: async (bot, { dump }) => { for (const i of bot.inventory.items()) if (dump(i, i.slot)) { box[i.name] = i.count; w.slots[i.slot] = null; } w.sendSlots(); await new Promise(r => setTimeout(r, 200)); } };
  const r = await run({ size: 7, home: FAR, items: [[36, "iron_pickaxe"], [11, "raw_iron", 9]] }, { resources: ["iron"], homeCommand: "/home", teleportWaitSeconds: 0, explore: false, dropUnwanted: "always", fortuneCombine: false }, { homeDump }); w = r.w;
  await until(() => r.p.job(), 5000); await r.p.call("PUT", "/gathering/1/config", { resources: "diamond" });
  await until(() => box.raw_iron === 9, 25000, "the iron at home"); assert.equal(w.log.tossed, 0);
  await until(() => !("dumpBeforeSwitch" in r.p.stored("gathering_jobs")[1]), 3000); assert.ok(!("protect" in r.p.stored("gathering_jobs")[1])); await r.end();
});
test("takes nothing into its hand while Auto eat is having a bite", T, async () => {
  let eats = false; const bad = [], autoeat = { isEating: id => id === 1 && eats };
  const { w, end } = await run({ items: [[36, "iron_pickaxe"]] }, { resources: ["stone"] }, { autoeat });
  await until(() => w.log.broken.length > 1, 20000); eats = true; await new Promise(r => setTimeout(r, 900)); const n = w.log.broken.length, set = w.bot.setQuickBarSlot;
  w.bot.setQuickBarSlot = q => { if (eats) bad.push(q); set(q); }; set(5);
  await new Promise(r => setTimeout(r, 1500)); assert.equal(w.log.broken.length, n); assert.deepEqual(bad, []); eats = false; await until(() => w.log.broken.length > n, 10000); await end();
});
