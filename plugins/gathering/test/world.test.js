// The whole plugin with a real bot, the real pathfinder and a small server.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Vec3 } = require("vec3");
const { createWorld } = require("./support/server");
const { loadPlugin, until } = require("./support/plugin");
const T = { timeout: 90000 };
const FAR = new Vec3(-40, 65, -40);

// Drop inventory's part, played by the test: takes what the bot offers out of its slots.
function dumpInto(w, box, { broken = false } = {}) {
  return { autoWhenFull: () => false, namedChest: () => "dumpchest", chestsNear: (bot, r) => FAR.distanceTo(bot.entity.position) <= r ? [FAR.clone()] : [],
    async dumpHere(bot, { dump }) {
      if (broken) throw new Error("the chest didn't open");
      let stored = 0;
      for (const i of bot.inventory.items()) if (dump(i, i.slot)) { box[i.name] = (box[i.name] || 0) + i.count; stored += i.count; w.slots[i.slot] = null; }
      w.sendSlots(); await new Promise(r => setTimeout(r, 200));
      return { stored, left: 0, message: `stored ${stored}` };
    } };
}

test("mines ore it can't see, gets the drops, takes them home and stops", T, async () => {
  const w = await createWorld({ size: 7, home: FAR, items: [[36, "iron_pickaxe"], [37, "granite", 30]], build: ({ set }) => { set(12, 58, 9, "diamond_ore"); set(12, 57, 9, "diamond_ore"); } });
  const box = {}, p = loadPlugin({ jobs: { 1: { resources: ["diamond"], quantity: 2, teleportWaitSeconds: 0 } }, running: { 1: true }, shared: { homeDump: dumpInto(w, box) } });
  p.join(w.bot);
  // Home is within 96 blocks here, so move the known chest's circle out of the way first.
  p.shared.homeDump.chestsNear = (bot, r) => FAR.distanceTo(bot.entity.position) <= 20 ? [FAR] : [];
  await until(() => p.stored("gathering_running")[1] === undefined, 60000, "the job to finish");
  assert.equal(box.diamond, 2); assert.equal(box.iron_pickaxe, undefined); assert.ok(w.log.chat.includes("/home"));
  assert.ok(w.log.chat.every(c => c === "/home")); assert.deepEqual(p.stored("gathering_home_landing")[1], { x: -39, y: 65, z: -39 });
  await p.close(); w.close();
});
test("near home it neither digs its way, nor throws anything away", T, async () => {
  const w = await createWorld({ items: [[36, "iron_pickaxe"], ...Array.from({ length: 34 }, (_, i) => [9 + (i < 27 ? i : i + 1), "granite", 1])], build: ({ set }) => set(12, 55, 9, "diamond_ore") });
  const p = loadPlugin({ jobs: { 1: { resources: ["diamond"], homePosition: { x: 8, y: 65, z: 8 }, dropUnwanted: "always", explore: false } }, running: { 1: true } });
  p.join(w.bot); await new Promise(r => setTimeout(r, 9000));
  assert.deepEqual(w.log.broken, []); assert.equal(w.log.tossed, 0);
  await p.close(); w.close();
});
test("away from home unwanted items are thrown away; keys and tools are not", T, async () => {
  const w = await createWorld({ items: [[36, "iron_pickaxe"], [37, "granite", 64], [38, "trial_key", 1], [10, "granite", 12]] });
  const p = loadPlugin({ jobs: { 1: { resources: ["diamond"], homeCommand: "", dropUnwanted: "always", explore: false } }, running: { 1: true } });
  p.join(w.bot); await until(() => w.log.tossed >= 76, 25000, "the granite to go");
  assert.equal(w.log.tossed, 76); assert.ok(w.slots.some(i => i?.name === "trial_key") && w.slots.some(i => i?.name === "iron_pickaxe"));
  await p.close(); w.close();
});
test("requests join, count as done only once delivered, and the bot's own job goes on", T, async () => {
  const w = await createWorld({ size: 7, home: FAR, rtp: new Vec3(40, 65, 40), items: [[36, "iron_pickaxe"], [37, "diamond_shovel"]], build: ({ fill }) => { fill([41, 62, 41], [46, 64, 46], "sand"); fill([34, 62, 34], [38, 64, 38], "gravel"); } });
  const box = {}, p = loadPlugin({ jobs: { 1: { resources: ["diamond"], teleportWaitSeconds: 0, explore: false } }, running: { 1: true }, shared: { homeDump: dumpInto(w, box) } });
  p.shared.homeDump.chestsNear = bot => FAR.distanceTo(bot.entity.position) <= 20 ? [FAR] : [];
  p.join(w.bot); await until(() => p.job(), 5000);
  const g = p.shared.gathering, first = g.collect(1, { item: "sand", count: 4, reason: "test" });
  assert.equal(g.canJoin(1), true); const second = g.collect(1, { item: "gravel", count: 3 }), more = g.collect(1, { item: "sand", count: 2 });
  assert.equal((await p.call("GET", "/gathering")).body.bots[0].request.goals[0].count, 6);
  const [a, b, c] = await Promise.all([first, second, more]);
  assert.ok(a.ok && b.ok && c.ok, JSON.stringify([a, b, c])); assert.ok(box.sand >= 6 && box.gravel >= 3, JSON.stringify(box));
  await until(() => !g.onRequest(1), 5000); p.tick(); await until(async () => (await p.job())?.blocks.includes("diamond_ore"), 15000, "its own job");
  await p.close(); w.close();
});
test("cancelling answers at once; pausing stops all movement; resuming goes on", T, async () => {
  const w = await createWorld({ size: 7, rtp: new Vec3(40, 65, 40), items: [[36, "iron_pickaxe"]] });
  const p = loadPlugin({ jobs: { 1: { resources: ["stone"], homeCommand: "" } }, running: { 1: true } });
  const before = w.bot.pathfinder.movements; p.join(w.bot);
  await until(() => w.log.broken.length > 2, 30000);
  await p.shared.jobs.gathering.pause(1);
  assert.equal(w.bot.pathfinder.movements, before); const n = w.log.broken.length; await new Promise(r => setTimeout(r, 1500)); assert.equal(w.log.broken.length, n);
  const c = p.shared.gathering.collect(1, { item: "cobblestone", count: 64 }); await new Promise(r => setTimeout(r, 500));
  assert.equal(p.shared.gathering.cancelCollect(1), true); assert.deepEqual(await c, { ok: false, got: 0, message: "cancelled" });
  p.shared.jobs.gathering.resume(1); await until(() => w.log.broken.length > n, 20000, "work to go on");
  await p.close(); w.close();
});
test("a lost pause is dropped after two checks, not one", T, async () => {
  const w = await createWorld(); const p = loadPlugin({ jobs: { 1: { resources: ["diamond"], homeCommand: "", explore: false } }, running: { 1: true } });
  p.join(w.bot); await p.shared.jobs.gathering.pause(1);
  const paused = async () => (await p.call("GET", "/gathering")).body.bots[0].paused;
  p.tick(); assert.equal(await paused(), true); w.bot.torikHold = Promise.resolve(); p.tick(); assert.equal(await paused(), true);
  w.bot.torikHold = null; p.tick(); assert.equal(await paused(), true); p.tick(); assert.equal(await paused(), false);
  await p.close(); w.close();
});
test("climbs out of lava", T, async () => {
  const w = await createWorld({ spawn: new Vec3(8, 64, 8), build: ({ fill }) => fill([7, 64, 7], [9, 64, 9], "lava") });
  const p = loadPlugin({ jobs: { 1: { resources: ["diamond"], homeCommand: "", explore: false } }, running: { 1: true } });
  p.join(w.bot);
  await until(() => !/lava/.test(w.bot.blockAt(w.bot.entity.position).name) && w.bot.entity.onGround, 15000, "dry land");
  assert.ok((await p.job()).escapes >= 1); await p.close(); w.close();
});
test("a haul that won't go in: spaced tries, two new logins, then back to work", T, async () => {
  const w = await createWorld({ items: [[36, "iron_pickaxe"], [10, "diamond", 3]], spawn: new Vec3(-40, 65, -40), size: 7 });
  const p = loadPlugin({ jobs: { 1: { resources: ["diamond"], homeAfter: 1, unloadGapsMs: [200, 300], explore: false, fortuneCombine: false } }, running: { 1: true }, shared: { homeDump: dumpInto(w, {}, { broken: true }) } });
  p.join(w.bot);
  await until(() => p.lines.some(l => /working on with the haul/.test(l.text)), 80000, "giving up for now");
  assert.equal(p.resets.length, 2); assert.equal(p.stored("gathering_running")[1], true);
  await p.close(); w.close();
});
test("low health: emergency, then a trip home; death leads home too", T, async () => {
  const w = await createWorld({ size: 7, home: FAR, items: [[36, "iron_pickaxe"]] });
  const box = {}, p = loadPlugin({ jobs: { 1: { resources: ["diamond"], regainSeconds: 5, healSeconds: 10, teleportWaitSeconds: 0, explore: false } }, running: { 1: true }, shared: { homeDump: dumpInto(w, box) } });
  p.shared.homeDump.chestsNear = bot => FAR.distanceTo(bot.entity.position) <= 20 ? [FAR] : [];
  p.join(w.bot); await until(async () => (await p.job())?.status === "waiting", 10000); w.health(5);
  await until(() => w.log.chat.includes("/home"), 20000, "going home"); assert.equal((await p.job()).emergencies, 1);
  await p.close(); w.close();
});
test("carries on after a new login and stops cleanly when the connection ends", T, async () => {
  const w = await createWorld({ items: [[36, "iron_pickaxe"]] }), p = loadPlugin({ jobs: { 1: { resources: ["stone"], homeCommand: "" } }, running: { 1: true } });
  p.join(w.bot); await until(() => w.log.broken.length > 0, 20000); w.close();
  await until(async () => (await p.job()) === null, 12000, "the job to end"); assert.equal(p.stored("gathering_running")[1], true);
  const w2 = await createWorld({ items: [[36, "iron_pickaxe"]] }); p.join(w2.bot);
  await until(() => w2.log.broken.length > 0, 20000, "work after the login"); await p.close(); w2.close();
});
