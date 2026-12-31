// Sand and gravel that fall, water that runs, air that runs out. And a bot that lacks a tool.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Vec3 } = require("vec3");
const { createWorld } = require("./support/server");
const { loadPlugin, until } = require("./support/plugin");
const T = { timeout: 130000 }, nap = ms => new Promise(r => setTimeout(r, ms));
const SHOVEL = [36, "diamond_shovel"], PICK = [37, "diamond_pickaxe"], BLOCKS = [38, "cobblestone", 64];

async function begin(world, job, running = true) {
  const w = await createWorld({ physics: true, fallDamage: true, items: [SHOVEL, PICK, BLOCKS], ...world });
  const p = loadPlugin({ jobs: { 1: { fortuneCombine: false, homeCommand: "", keepBlocks: 64, where: "here", ...job } }, running: running ? { 1: true } : {} });
  p.join(w.bot);
  return { w, p, end: async () => { await p.close(); w.close(); } };
}
const column = (w, x, z, from, to) => { for (let y = from; y <= to; y++) w.set(x, y, z, "sand"); };

test("buried by a column of sand it digs itself out at once", T, async () => {
  const { w, end } = await begin({ spawn: new Vec3(8, 61, 8), build: k => { k.fill([8, 61, 8], [8, 64, 8], "air"); } }, { resources: ["diamond"], explore: false });
  await nap(2000); column(w, 8, 8, 62, 68);
  await until(() => w.log.smothered > 0 || w.log.broken.length, 5000, "the sand");
  await nap(12000);
  assert.ok(w.log.health >= 12, `health ${w.log.health}`); assert.ok(w.log.broken.filter(n => n === "sand").length >= 1);
  const lost = w.log.smothered; await nap(3000); assert.equal(w.log.smothered, lost, "still buried");
  await end();
});
test("goes through a bank of sand without the sand coming down on its head", T, async () => {
  const { w, end } = await begin({ spawn: new Vec3(8, 60, 8), build: k => {
    k.fill([8, 60, 8], [8, 61, 8], "air");
    for (let x = 9; x <= 13; x++) { k.fill([x, 60, 8], [x, 63, 8], "sand"); k.fill([x, 64, 8], [x, 66, 8], x % 2 ? "sand" : "gravel"); }
    k.set(14, 60, 8, "diamond_ore");
  } }, { resources: ["diamond"] });
  await until(() => w.log.broken.includes("diamond_ore"), 60000, "the ore"); await nap(3000);
  assert.equal(w.log.smothered || 0, 0); await end();
});
test("takes the sand from over its head only when nothing more rests on it", T, async () => {
  const { w, end } = await begin({ spawn: new Vec3(8, 60, 8), build: k => {
    k.fill([7, 60, 7], [10, 61, 9], "air"); k.fill([8, 62, 8], [8, 70, 8], "sand");
  } }, { resources: ["sand"], explore: false });
  await until(() => w.log.broken.filter(n => n === "sand").length >= 7, 60000, "the sand");
  assert.equal(w.log.smothered || 0, 0); await end();
});
test("under a roof of sand in the water it makes itself a way up and lives", T, async () => {
  const { w, end } = await begin({ spawn: new Vec3(8, 55, 8), build: k => {
    k.fill([2, 54, 2], [14, 54, 14], "stone"); k.fill([2, 55, 2], [14, 64, 14], "water"); k.fill([2, 58, 2], [14, 60, 14], "sand");
  } }, { resources: ["diamond"], explore: false });
  w.log.air = 200;
  await until(() => !/water|sand/.test(w.get(Math.floor(w.log.pos.x), Math.floor(w.log.pos.y + 1.62), Math.floor(w.log.pos.z)) || ""), 60000, "air");
  assert.ok(w.log.health >= 10, `health ${w.log.health}`); assert.ok((w.log.smothered || 0) <= 2); await end();
});
test("comes up for air although it is waiting for a teleport", T, async () => {
  const { w, p, end } = await begin({ spawn: new Vec3(8, 50, 8), build: k => k.fill([0, 50, 0], [16, 64, 16], "water") }, { resources: ["diamond"], where: "rtp", rtpCommand: "/nowhere" });
  await nap(60000);
  assert.equal(w.log.drowned || 0, 0, `lost ${w.log.drowned}: ${p.logs.map(l => l.text).slice(-5).join(" | ")}`); await end();
});
test("a request for something it has no tool for ends at once and says which tool", T, async () => {
  const { w, p, end } = await begin({ items: [[36, "wooden_pickaxe"]], build: k => k.fill([2, 60, 2], [5, 63, 5], "iron_ore") }, { resources: ["dirt"] }, false);
  const ask = (item, extra) => p.shared.gathering.collect(1, { item, count: 5, reason: "a test", where: "here", there: true, keep: true, hold: true, timeoutMs: 60000, ...extra });
  const t = Date.now(), r = await ask("raw_iron"); assert.equal(r.ok, false); assert.match(r.message, /needs a stone pickaxe/); assert.ok(Date.now() - t < 5000);
  w.slots[36] = null; w.sendSlots(); await nap(300);
  assert.match((await ask("cobblestone")).message, /needs a wooden pickaxe/);
  await end();
});
test("when its last pickaxe breaks on the way, a request ends within seconds", T, async () => {
  const { w, p, end } = await begin({ items: [[36, "stone_pickaxe"], [37, "dirt", 5]] }, { resources: ["dirt"] }, false);
  const asked = p.shared.gathering.collect(1, { item: "cobblestone", count: 200, reason: "a test", where: "here", there: true, keep: true, hold: true, timeoutMs: 100000 });
  await until(() => w.log.broken.filter(n => n === "stone").length >= 3, 40000, "some stone");
  w.slots[36] = null; w.sendSlots(); const t = Date.now(), r = await asked;
  assert.match(r.message, /needs a wooden pickaxe/); assert.ok(Date.now() - t < 15000, `${Date.now() - t} ms`); await end();
});
test("a request that comes before the server has sent the bag waits for it", T, async () => {
  const w = await createWorld({ items: [[36, "stone_pickaxe"]] }), p = loadPlugin({ jobs: { 1: { fortuneCombine: false, homeCommand: "", resources: ["dirt"] } } });
  const bag = w.slots[36]; await nap(300); w.slots[36] = null; w.sendSlots(); await nap(200); p.join(w.bot);
  const asked = p.shared.gathering.collect(1, { item: "cobblestone", count: 3, reason: "a test", where: "here", there: true, keep: true, hold: true, timeoutMs: 60000 });
  await nap(800); w.slots[36] = bag; w.sendSlots();
  const r = await asked; assert.equal(r.ok, true, r.message); await p.close(); w.close();
});
test("goes round ore its pickaxe is too weak for", T, async () => {
  const { w, end } = await begin({ spawn: new Vec3(8, 55, 8), items: [[36, "wooden_pickaxe"], BLOCKS], build: k => {
    k.fill([8, 55, 8], [8, 56, 8], "air"); k.fill([10, 54, 7], [10, 57, 9], "iron_ore"); k.set(13, 55, 8, "coal_ore");
  } }, { resources: ["coal"] });
  await until(() => w.log.broken.includes("coal_ore"), 60000, "the coal"); assert.ok(!w.log.broken.includes("iron_ore")); await end();
});
test("a mob hitting a stuck bot that waits for its teleport is still run from", { timeout: 200000 }, async () => {
  // The first teleport works, the ones after it lead nowhere.
  const spot = new Vec3(48.5, 65, 48.5); let used = 0;
  const { w, p, end } = await begin({ size: 5, rtp: () => { used++; return new Vec3(48, 65, 48); } }, { resources: ["diamond"], branchY: 60, where: "rtp", rtpCommand: "/rtp", teleportWaitSeconds: 20 });
  await until(() => used === 1 && w.bot.entity.position.distanceTo(spot) < 3, 20000, "the first teleport");
  // Held on the spot until it calls itself stuck.
  const hold = setInterval(() => { const q = w.bot.entity.position; if (q.distanceTo(spot) > 0.7) { q.update(spot); w.bot.entity.velocity.set(0, 0, 0); } }, 100);
  await until(() => used > 1, 150000, "the teleport asked for while stuck"); clearInterval(hold);
  await nap(500);
  const mob = { id: 900, name: "zombie", type: "hostile", position: w.bot.entity.position.offset(1.2, 0, 0), velocity: new Vec3(0, 0, 0), width: 0.6, height: 1.9, metadata: [] };
  w.bot.entities[900] = mob; w.bot.emit("entitySpawn", mob);
  await nap(1000); w.health(14);
  await until(() => w.bot.entity.position.distanceTo(mob.position) > 6, 9000, `getting away (${JSON.stringify(await p.job()).slice(0, 80)})`);
  await end();
});
test("takes dry sand a little further away before sand under water", T, async () => {
  const { w, end } = await begin({ build: k => { k.fill([10, 62, 5], [14, 64, 11], "water"); k.fill([10, 61, 5], [14, 61, 11], "sand"); k.fill([-8, 64, 5], [-6, 64, 11], "sand"); } }, { resources: ["sand"], explore: false });
  await until(() => w.log.broken.filter(n => n === "sand").length >= 15, 60000, "the sand");
  assert.equal(w.get(12, 61, 8), "sand"); assert.equal(w.get(-7, 64, 8), "air"); await end();
});
// Live (2026-12-30): "in water, and  doesn't work": a bot sent by another job had no /rtp at all, and swam for seven minutes.
for (const rescue of ["/rtp", null]) test(rescue ? "out at sea on another job's request it uses the /rtp it was given" : "without one it uses none", T, async () => {
  const { w, p, end } = await begin({ size: 5, spawn: new Vec3(8, 62, 8), rtp: () => new Vec3(48, 75, 48), build: k => { k.fill([-72, 52, -72], [72, 64, 72], "water"); k.fill([44, 60, 44], [52, 74, 52], "dirt"); } }, { resources: ["diamond"], explore: false, where: "rtp", rtpCommand: "/other" }, false);
  p.shared.gathering.collect(1, { item: "dirt", count: 3, reason: "a test", where: "here", there: true, keep: true, hold: true, rescue, timeoutMs: 45000 });
  if (rescue) await until(() => w.log.chat.includes("/rtp"), 60000, "the /rtp"); else await nap(30000); assert.ok(!w.log.chat.includes("/other")); assert.equal(w.log.chat.includes("/rtp"), !!rescue); await end();
});

// Live (2026-12-30): a request for cobbled deepslate looked only for blocks that are cobbled already. Those hardly exist, so
// the bot walked about, called every place a poor one and teleported on, for forty minutes.
const deep = k => { k.fill([-32, 8, -32], [47, 40, 47], "stone"); k.fill([-32, -16, -32], [47, 7, 47], "deepslate"); };
for (const mineMode of ["xray", "legit"]) test(`cobbled deepslate from far above it: digs down to the layer and stays there (${mineMode})`, T, async () => {
  const { w, p, end } = await begin({ size: 2, rtp: () => new Vec3(8, 65, 8), build: deep }, { resources: ["diamond"], searchRadius: 32, mineMode });
  const r = await p.shared.gathering.collect(1, { item: "cobbled_deepslate", count: 30, reason: "a test", where: "rtp", there: true, keep: true, hold: true, timeoutMs: 150000 });
  assert.ok(r.ok, r.message); assert.ok(r.got >= 30); assert.ok(w.bot.entity.position.y < 9); assert.ok(!w.log.chat.includes("/rtp"), "no teleporting on"); await end();
});
test("no digging for deepslate in a world that doesn't go down that far", T, async () => {
  const { w, p, end } = await begin({ size: 2, rtp: () => new Vec3(8, 65, 8), build: deep }, { resources: ["diamond"], searchRadius: 32 }); w.bot.game.minY = 0;
  const r = await p.shared.gathering.collect(1, { item: "cobbled_deepslate", count: 30, reason: "a test", where: "here", there: true, keep: true, hold: true, timeoutMs: 15000 });
  assert.ok(!r.ok); assert.match(r.message, /has 0 of 30/); assert.ok(w.bot.entity.position.y > 60); await end();
});
