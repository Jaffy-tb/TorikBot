// Defects found while checking version 2.0.0 before release; each stays fixed.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Vec3 } = require("vec3");
const { createWorld } = require("./support/server");
const { loadPlugin, until } = require("./support/plugin");
const { goals } = require("mineflayer-pathfinder");
const T = { timeout: 80000 }, nap = ms => new Promise(r => setTimeout(r, ms));
const HOME = new Vec3(-40, 65, -40);
const run = async (world, cfg, { shared, before } = {}) => { const w = await createWorld(world), p = loadPlugin({ jobs: { 1: { homeCommand: "", ...cfg } }, running: { 1: true }, shared }); before?.(w, p); p.join(w.bot); return { w, p, end: async () => { await p.close(); w.close(); } }; };
// What the Zones plugin does: adds its rules to every rules object the pathfinder is given.
const zone = inside => w => { const pf = w.bot.pathfinder, set = pf.setMovements.bind(pf); pf.setMovements = m => { if (!m.__torikZones) { m.exclusionAreasBreak.push(b => b?.position && inside(b.position) ? Infinity : 0); m.exclusionAreasPlace.push(b => b?.position && inside(b.position) ? Infinity : 0); m.__torikZones = true; } return set(m); }; };

test("neither tunnels through nor mines in a protected zone, also after ordinary walking", T, async () => {
  const inside = p => p.x >= 11 && p.x <= 13; let broken = null;
  const { w, p, end } = await run({ items: [[36, "diamond_pickaxe"]], build: ({ set }) => { set(12, 65, 8, "melon"); set(4, 65, 8, "melon"); set(18, 58, 8, "diamond_ore"); } }, { resources: ["melon", "diamond"] }, { before: zone(inside) });
  w.bot.on("diggingCompleted", b => { if (b?.position && inside(b.position)) broken = b.position; });
  await until(() => w.log.broken.includes("melon") && w.log.broken.length > 12, 60000, "work outside the zone"); await nap(3000);
  assert.equal(broken, null); assert.equal(w.get(12, 65, 8), "melon"); assert.ok(p.logs.every(l => !/unexpected/.test(l.text))); await end();
});
test("a protection rule that fails means no digging, not free digging", T, async () => {
  const { w, end } = await run({ items: [[36, "diamond_pickaxe"]], build: ({ set }) => set(14, 58, 8, "diamond_ore") }, { resources: ["diamond"] }, { before: zone(() => { throw new Error("broken rule"); }) });
  await nap(12000); assert.deepEqual(w.log.broken, []); await end();
});
test("something picked up before the first step does no harm", T, async () => {
  const { w, p, end } = await run({}, { resources: ["sand"], explore: false }, { before: w => { w.bot.torikHold = Promise.resolve(); } });
  await nap(300); w.drop(8, 65, 8, "sand", 2); await nap(1500); w.bot.torikHold = null; w.drop(8, 65, 8, "sand", 3);
  await until(async () => (await p.job())?.total >= 3, 10000); await end();
});
test("a request ends in time even when the teleport never works", T, async () => {
  const { w, p, end } = await run({}, { resources: ["sand"], explore: false, teleportWaitSeconds: 0 });
  const r = await Promise.race([p.shared.gathering.collect(1, { item: "sand", count: 5, timeoutMs: 3000 }), nap(60000).then(() => null)]);
  assert.ok(r, "answered"); assert.equal(r.ok, false); assert.match(r.message, /gave up/); assert.ok(w.log.chat.includes("/rtp")); await end();
});
test("a request ends at once when the bot starves and has nothing to eat, and not when it has food or is fetching some", T, async () => {
  const ask = (p, item) => p.shared.gathering.collect(1, { item, count: 50, reason: "a test", where: "here", there: true, keep: true, hold: true, timeoutMs: 100000 });
  for (const [food, item, ends] of [[null, "dirt", true], [[37, "bread", 5], "dirt", false], [null, "melon_slice", false]]) {
    const { w, p, end } = await run({ items: [[36, "iron_pickaxe"], ...(food ? [food] : [])], build: ({ fill }) => fill([11, 65, 6], [13, 66, 10], "melon") }, { resources: ["sand"], explore: false, regainSeconds: 8 });
    let answer = null; ask(p, item).then(r => { answer = r; }); await until(() => w.log.broken.length >= 1, 20000, "some work");
    w.health(4, 0); await nap(5000);
    if (ends) { assert.equal(answer?.ok, false); assert.match(answer.message, /starving/); } else assert.equal(answer, null);
    await end();
  }
});
test("asked to unload while already healing at home: answered right away", T, async () => {
  const chest = Array(27).fill(null);
  const { w, p, end } = await run({ size: 7, spawn: HOME, chests: { "-38,65,-40": chest }, items: [[36, "iron_pickaxe"], [10, "diamond", 7]], build: ({ set }) => set(-38, 65, -40, "chest") },
    { resources: ["diamond"], homePosition: HOME, homeAfter: 1, dumpChests: [{ x: -38, y: 65, z: -40 }], healthThreshold: 3, healSeconds: 60, explore: false }, { before: w => w.health(10) });
  await until(async () => (await p.job())?.detail === "healing", 30000, "healing");
  const r = await Promise.race([p.shared.gathering.dumpTrip(1), nap(2000).then(() => null)]); assert.equal(r?.ok, true); assert.ok(w); await end();
});
test("swaps a Silk Touch pickaxe for the Fortune one of the same kind", async () => {
  const { createHandling } = require("../src/pack"); const slots = Array(46).fill(null), pick = (slot, name) => ({ slot, type: 5, name: "diamond_pickaxe", count: 1, components: [{ type: "enchantments", data: { [name]: 1n } }] });
  slots[36] = pick(36, "silk_touch"); slots[37] = pick(37, "fortune");
  const bot = { quickBarSlot: 0, inventory: { slots }, get heldItem() { return slots[36 + this.quickBarSlot]; }, setQuickBarSlot(q) { this.quickBarSlot = q; } };
  assert.equal(await createHandling({ bot, speed: { wait: async () => {} }, say() {} }).hold(slots[37]), true); assert.equal(bot.quickBarSlot, 1);
});
test("snow asks for a shovel, not a pickaxe, and is mined", T, async () => {
  const { w, end } = await run({ items: [[36, "iron_shovel"]], build: ({ fill }) => fill([10, 65, 8], [11, 65, 9], "snow_block") }, { resources: ["snow_block"], explore: false });
  await until(() => w.log.broken.filter(n => n === "snow_block").length === 4, 20000); await end();
});
test("Legit finds a visible block behind lots of buried ones", T, async () => {
  const { w, p, end } = await run({ items: [[36, "iron_pickaxe"]], build: ({ fill }) => fill([22, 65, 8], [22, 66, 9], "stone") }, { resources: ["stone"], mineMode: "legit", explore: false });
  await until(async () => (await p.job())?.total >= 2, 30000); assert.ok(w); await end();
});
test("mines on when a wanted drop has no room, instead of waiting for it", T, async () => {
  const fill = Array.from({ length: 35 }, (_, i) => [i < 27 ? 9 + i : 37 + i - 27, i ? "iron_axe" : "coal", i ? 1 : 3]);
  const { w, end } = await run({ items: [[36, "iron_pickaxe"], ...fill], build: ({ set }) => { set(12, 65, 8, "iron_ore"); set(12, 65, 9, "coal_ore"); set(12, 65, 10, "coal_ore"); } }, { resources: ["iron", "coal"], whenFull: "keep", explore: false });
  await until(() => w.log.broken.filter(n => n === "coal_ore").length === 2, 30000, "the coal"); await end();
});
test("kelp can be mined", T, async () => {
  const { w, end } = await run({ build: ({ fill, set }) => { fill([10, 62, 8], [12, 64, 10], "water"); set(11, 63, 9, "kelp"); } }, { resources: ["kelp"], explore: false });
  await until(() => w.log.broken.includes("kelp"), 25000); await end();
});
test("burning with low health and no water near doesn't start over all the time", T, async () => {
  const { w, p, end } = await run({}, { resources: ["diamond"], explore: false }, { before: w => { w.bot.entity.metadata[0] = 1; w.health(9); } });
  const t = setInterval(() => { if (w.bot.entity) w.bot.entity.metadata[0] = 1; }, 50); await nap(7000); clearInterval(t);
  const n = (await p.job()).escapes; assert.ok(n >= 1 && n <= 2, `${n} escapes`); await end();
});
test("split stacks in the same part of the inventory are merged", async () => {
  const { createHandling } = require("../src/pack"); const slots = Array(46).fill(null), inv = { slots, selectedItem: null }; const it = (slot, count) => ({ slot, name: "raw_iron", type: 3, count, stackSize: 64 });
  slots[10] = it(10, 40); slots[12] = it(12, 10);
  const bot = { inventory: inv, async clickWindow(s, b, m) { assert.equal(m, 0); const c = inv.selectedItem, x = slots[s]; if (!c) { inv.selectedItem = x; slots[s] = null; } else if (!x) { slots[s] = { ...c, slot: s }; inv.selectedItem = null; } else { x.count += c.count; inv.selectedItem = null; } } };
  assert.equal(await createHandling({ bot, speed: { wait: async () => {} }, say() {} }).mergeStacks(() => {}), true); assert.equal(slots[10].count, 50); assert.equal(inv.selectedItem, null);
});

test("after shutdown nothing starts, and requests still waiting get an answer", T, async () => {
  const { w, p, end } = await run({}, { resources: ["diamond"], explore: false });
  await until(() => p.job(), 5000); const station = p.shared.gathering;
  const first = station.collect(1, { item: "sand", count: 1 }); await nap(300);
  const waiting = station.collect(1, { item: "dirt", count: 1 });
  await p.plugin.shutdown(); const said = w.log.chat.length;
  assert.equal((await first).ok, false); assert.equal((await waiting).ok, false);
  assert.equal((await station.collect(1, { item: "dirt", count: 1 })).ok, false);
  p.tick(); await nap(3000); assert.equal(w.log.chat.length, said); await end();
});
test("leaves a bot that Combat holds completely alone, even in danger", T, async () => {
  const { w, end } = await run({ items: [[36, "iron_pickaxe"]] }, { resources: ["stone"] });
  await until(() => w.log.broken.length > 1, 20000);
  const goal = new goals.GoalNearXZ(40, 40, 1); let touched = 0;
  w.bot.torikHold = Promise.resolve(); w.bot.pathfinder.setGoal(goal);
  await nap(600); w.bot.health = 9; w.bot.entity.metadata[0] = 1;
  const real = w.bot.pathfinder.setGoal; w.bot.pathfinder.setGoal = (...a) => { touched++; return real.apply(w.bot.pathfinder, a); };
  await nap(2500); assert.equal(touched, 0); assert.equal(w.bot.pathfinder.goal, goal);
  w.bot.pathfinder.setGoal = real; w.bot.entity.metadata[0] = 0; w.bot.health = 20; w.bot.torikHold = null; const n = w.log.broken.length;
  await until(() => w.log.broken.length > n, 15000, "work again"); await end();
});
for (const items of [[], [[36, "diamond_pickaxe"]]]) test(`leaves an islet it can't tunnel away from, ${items.length ? "with" : "without"} a pickaxe`, T, async () => {
  const { w, end } = await run({ size: 7, items, build: ({ fill }) => { fill([-8, 58, -8], [24, 64, 24], "water"); fill([7, 58, 7], [9, 64, 9], "stone"); } }, { resources: ["diamond"], branchY: 65 });
  await until(() => Math.hypot(w.bot.entity.position.x - 8, w.bot.entity.position.z - 8) > 8, 60000, "leaving"); await end();
});
test("notices that it is being put back all the time", { timeout: 130000 }, async () => {
  const { w, p, end } = await run({ size: 7, rtp: () => new Vec3(50, 65, 50), items: [[36, "diamond_pickaxe"]] }, { resources: ["diamond"], branchY: 60 });
  const spot = new Vec3(8.5, 65, 8.5), t = setInterval(() => { const q = w.bot.entity.position; if (q.x < 30 && q.distanceTo(spot) > 0.7) { q.update(spot); w.bot.entity.velocity.set(0, 0, 0); } }, 100);
  await until(() => p.lines.some(l => /stuck \(/.test(l.text)), 110000, "the recovery"); clearInterval(t); await end();
});
test("goes home for a new pickaxe every time one breaks", { timeout: 200000 }, async () => {
  let w; const FAR = new Vec3(-70, 65, -70), homeDump = { namedChest: () => "dumpchest", autoWhenFull: () => false, chestsNear: bot => FAR.distanceTo(bot.entity.position) <= 20 ? [FAR] : [], dumpHere: async (bot, { dump }) => { for (const i of bot.inventory.items()) if (dump(i, i.slot)) w.slots[i.slot] = null; w.sendSlots(); await nap(200); } };
  const r = await run({ size: 13, home: FAR, items: [[36, "iron_pickaxe"]] }, { resources: ["stone"], homeCommand: "/home", teleportWaitSeconds: 0, fortuneCombine: false }, { shared: { homeDump } }); w = r.w;
  const trips = () => w.log.chat.filter(c => c === "/home").length;
  for (let n = 1; n <= 3; n++) {
    const mined = w.log.broken.length; await until(() => w.log.broken.length > mined, 60000, `work, round ${n}`);
    const pick = w.slots.findIndex(i => i?.name === "iron_pickaxe"), item = w.slots[pick]; w.slots[pick] = null; w.sendSlots();
    await until(() => trips() >= n, 25000, `trip ${n}`); await nap(4000);
    w.slots[pick] = item; w.sendSlots();
  }
  await r.end();
});
