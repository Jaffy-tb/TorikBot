// Lava, and dangers the bot can't simply walk away from.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Vec3 } = require("vec3");
const { createWorld } = require("./support/server");
const { loadPlugin, until } = require("./support/plugin");
const T = { timeout: 90000 }, nap = ms => new Promise(r => setTimeout(r, ms));
const run = async (world, cfg) => { const w = await createWorld(world), p = loadPlugin({ jobs: { 1: { homeCommand: "", teleportWaitSeconds: 0, ...cfg } }, running: { 1: true } }); return { w, p, go: () => p.join(w.bot), end: async () => { await p.close(); w.close(); } }; };
const touchesLava = b => { const p = b.entity.position; return b.entity.isInLava || [-0.3, 0.3].some(x => [-0.3, 0.3].some(z => /lava/.test(b.blockAt(p.offset(x, 0.1, z))?.name || ""))); };
const calm = async (w, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (touchesLava(w.bot)) return false; await nap(50); } return true; };

test("stands half in lava at the edge of a lake: steps away from it at once", T, async () => {
  const { w, p, go, end } = await run({ build: ({ fill }) => fill([9, 63, 0], [24, 64, 24], "lava") }, { resources: ["wood"], explore: false });
  w.teleport(new Vec3(8.3, 64.4, 8)); await nap(300); go();
  await until(() => !touchesLava(w.bot), 10000, "leaving the lava"); assert.ok(await calm(w, 4000));
  assert.ok((await p.job()).escapes < 6, `${(await p.job()).escapes} escapes`); await end();
});
test("lands by random teleport at a lava lake: goes elsewhere", T, async () => {
  let n = 0; const { w, p, go, end } = await run({ size: 6, build: ({ fill }) => { fill([40, 60, 20], [70, 64, 60], "lava"); fill([39, 60, 38], [42, 64, 42], "stone"); }, rtp: () => ++n === 1 ? new Vec3(41, 65, 40) : new Vec3(-50, 65, -50) }, { resources: ["wood"], where: "rtp", explore: false });
  go(); await until(() => n >= 2, 60000, "a second teleport"); await nap(1500); assert.ok(w.bot.entity.position.x < 0); assert.ok((await p.job()).escapes < 6); await end();
});
test("in lava at ore depth with rock all round: teleports out instead of trying for ever", T, async () => {
  let n = 0; const { w, p, go, end } = await run({ size: 6, spawn: new Vec3(8, 48, 8), items: [[36, "iron_pickaxe"]], build: ({ fill }) => fill([7, 48, 7], [9, 50, 9], "lava"), rtp: () => { n++; return new Vec3(-50, 65, -50); } }, { resources: ["diamond"], where: "here", explore: false });
  go(); await until(() => n > 0, 45000, "the teleport"); await nap(1500); assert.ok(!touchesLava(w.bot)); assert.ok((await p.job()).escapes < 20, `${(await p.job()).escapes} escapes`); await end();
});
test("an escape that can't move the bot leads to a teleport, and a trip that was asked for still runs", T, async () => {
  let n = 0; const HOME = new Vec3(-60, 65, -60), spot = new Vec3(8.5, 64.4, 8.5);
  const { w, p, go, end } = await run({ size: 6, home: HOME, build: ({ fill }) => fill([5, 63, 5], [12, 64, 12], "lava"), rtp: () => { n++; return new Vec3(50, 65, 50); } }, { resources: ["wood"], where: "rtp", homeCommand: "/home", homePosition: { x: -60, y: 65, z: -60 }, explore: false });
  w.bot.entity.position.update(spot);
  const t = setInterval(() => { const q = w.bot.entity.position; if (Math.hypot(q.x - 8, q.z - 8) < 12) { q.update(spot); w.bot.entity.velocity.set(0, 0, 0); } }, 20);
  n = 0; go(); await until(() => p.job(), 5000); await nap(2000); p.shared.gathering.goHome(1);
  await until(() => w.log.chat.includes("/home"), 60000, "the trip home"); clearInterval(t); assert.ok(n >= 1); await end();
});
test("a creeper it can't get away from doesn't keep it busy for ever", T, async () => {
  const { w, p, go, end } = await run({ items: [[36, "iron_pickaxe"]], spawn: new Vec3(8, 50, 8), build: ({ fill }) => fill([7, 50, 7], [9, 51, 9], "air") }, { resources: ["stone"] });
  const mob = { id: 777, name: "creeper", type: "hostile", position: new Vec3(9, 50, 11), velocity: new Vec3(0, 0, 0), width: 0.6, height: 1.7, metadata: [] }; w.bot.entities[777] = mob;
  go(); await nap(25000); const j = await p.job(); assert.ok(j.escapes >= 1 && j.escapes < 12, `${j.escapes} escapes`); assert.ok(w.log.broken.length > 0, "still works"); await end();
});
test("a tunnel stops when lava runs in ahead, and a drop next to lava is left alone", T, async () => {
  const { w, p, go, end } = await run({ spawn: new Vec3(8, 50, 8), items: [[36, "diamond_pickaxe"]], build: ({ fill, set }) => { fill([8, 50, 8], [30, 51, 8], "air"); set(40, 51, 8, "diamond_ore"); } }, { resources: ["diamond"], explore: false });
  let hot = false; const t = setInterval(() => { hot ||= touchesLava(w.bot); }, 30);
  go(); await until(() => w.bot.entity.position.x > 13, 20000, "the way"); const x = Math.floor(w.bot.entity.position.x) + 3; w.set(x, 50, 8, "lava"); w.set(x, 49, 8, "lava"); w.drop(x, 50, 8, "diamond", 1);
  await nap(8000); clearInterval(t); assert.equal(hot, false); await end();
});
test("every shaft is logged with its levels and why it ended", T, async () => {
  const { p, w, go, end } = await run({ items: [[36, "diamond_pickaxe"]], build: ({ set }) => set(8, 46, 8, "diamond_ore") }, { resources: ["diamond"], homeCommand: "/home" });
  go(); await until(() => p.logs.some(l => /shaft from level 65 down to \d+, ended: /.test(l.text)), 40000, "the log line"); assert.ok(w); await end();
});
test("in a shallow pool of lava at ore depth, with a set work place: teleports out within seconds", T, async () => {
  let n = 0; const { w, go, end } = await run({ size: 6, spawn: new Vec3(8, 48, 8), items: [[36, "iron_pickaxe"]], build: ({ fill, set }) => { fill([7, 48, 7], [9, 50, 9], "air"); fill([7, 48, 7], [9, 48, 9], "lava"); set(14, 48, 8, "diamond_ore"); }, rtp: () => { n++; return new Vec3(-50, 65, -50); } }, { resources: ["diamond"], where: "here", explore: false });
  const t = Date.now(); go(); await until(() => n > 0, 30000, "the teleport"); assert.ok(Date.now() - t < 20000); await nap(1500); assert.ok(!touchesLava(w.bot)); await end();
});
const FIRE = /^(fire|soul_fire)$/;
const touchesFire = bot => [-0.3, 0.3].some(x => [-0.3, 0.3].some(z => FIRE.test(bot.blockAt(bot.entity.position.offset(x, 0.1, z))?.name || "")));
test("fire that only its side touches is noticed at full health, and left", T, async () => {
  const { w, p, go, end } = await run({ build: ({ set }) => { set(9, 65, 8, "fire"); set(9, 65, 9, "fire"); } }, { resources: ["diamond"], where: "here", explore: false });
  await nap(300); w.teleport(new Vec3(8.25, 65, 8)); await until(() => touchesFire(w.bot), 3000, "standing in the fire"); await nap(300); w.fire(true); go();
  await until(() => !touchesFire(w.bot), 6000, "getting away"); w.fire(false); await nap(1500);
  assert.ok(!touchesFire(w.bot)); assert.ok(p.logs.some(l => /danger: fire/.test(l.text))); await end();
});
test("a drop in the fire is left alone", T, async () => {
  let hot = false; const { w, go, end } = await run({ build: ({ set }) => set(14, 65, 8, "fire") }, { resources: ["diamond"], where: "here", explore: false });
  const t = setInterval(() => { hot ||= touchesFire(w.bot); }, 30); go(); await nap(1500); w.drop(14, 65, 8, "diamond", 1); w.drop(4, 65, 8, "diamond", 1);
  await until(() => w.slots.some(i => i?.name === "diamond"), 20000, "the other drop"); await nap(4000); clearInterval(t); assert.equal(hot, false); await end();
});
