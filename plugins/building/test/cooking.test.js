// A bot on its own cooks what it hunted instead of eating it raw.
const test = require("node:test"), assert = require("node:assert"), { Vec3 } = require("vec3");
const { createWorld } = require("./support/world"), { addBenches } = require("./support/benches"), { lib } = require("./support/build");
const { createAlone } = require("../src/alone"), { createTravel } = require("../src/travel"), handmade = require("../src/handmade");
async function cookOut(fn, more = {}) {
  const w = await createWorld({ size: 3 }), L = n => lib[n]; addBenches(w, null, { ms: 60 }); handmade._test.fast(60);
  try {
    const b = await w.join("hunter", new Vec3(8.5, 65, 8.5)), has = n => b.inventory.items().filter(i => i.name === n).reduce((t, i) => t + i.count, 0), give = async l => { for (const [n, c] of Object.entries(l)) w.give("hunter", n, c); await new Promise(r => setTimeout(r, 300)); }, logs = [], asked = [];
    await new Promise(r => setTimeout(r, 400));
    const gathering = { canGather: () => true, cancelCollect() {}, collect: async (id, q) => { asked.push(q.item); return more.collect ? more.collect(q, give) : { ok: false, got: 0, message: "none here" }; } };
    const a = createAlone({ bot: b, id: 1, settings: () => ({ hikeMax: 0 }), team: {}, travel: createTravel({ lib: L, goals: w.goals }), lib: L, goals: w.goals, shared: () => ({ gathering }), handmade, plain: () => true, box: { x1: 500, x2: 510, z1: 500, z2: 510 }, carried: has, canReturn: () => true, scale: 0.02, log: (l, t) => logs.push(t), cooksAtBase: more.cooksAtBase, crewFood: more.crewFood });
    await fn({ a, w, b, has, give, asked, logs, io: { check() {}, interrupted: () => false, say() {} } });
  } finally { w.close(); }
}
test("cooks the meat it needs for itself, takes table and furnace along, and keeps the rest raw", { timeout: 60000 }, () => cookOut(async t => {
  await t.give({ beef: 30, stone_pickaxe: 1, oak_log: 4, cobblestone: 20, coal: 6 });
  assert.equal(await t.a.cookMeat(t.io), 16, t.logs.join("; ")); assert.equal(t.has("cooked_beef"), 16); assert.equal(t.has("beef"), 14); assert.equal(t.has("furnace"), 1); assert.equal(t.has("crafting_table"), 1); assert.deepEqual(t.asked, []);
  assert.equal(await t.a.cookMeat(t.io), 0, "it has enough now");
}));
test("gets the coal it lacks first", { timeout: 60000 }, () => cookOut(async t => {
  await t.give({ chicken: 5, stone_pickaxe: 1, oak_log: 4, cobblestone: 20 });
  assert.equal(await t.a.cookMeat(t.io), 5, t.logs.join("; ")); assert.deepEqual(t.asked, ["coal"]); assert.equal(t.has("cooked_chicken"), 5);
}, { collect: async (q, give) => { await give({ [q.item]: q.count }); return { ok: true, got: q.count }; } }));
test("no cooking without a pickaxe, and none in the wild once the base has furnaces", { timeout: 60000 }, async () => {
  await cookOut(async t => { await t.give({ beef: 8, oak_log: 4, cobblestone: 20, coal: 6 }); assert.equal(await t.a.cookMeat(t.io), 0); assert.equal(t.has("beef"), 8); });
  await cookOut(async t => { await t.give({ beef: 8, stone_pickaxe: 1, oak_log: 4, cobblestone: 20, coal: 6 }); assert.equal(await t.a.cookMeat(t.io), 0); assert.equal(t.has("beef"), 8); }, { cooksAtBase: () => true });
});
test("goes out for the build with a sword and iron armor on, also when its diamond gear has to wait", { timeout: 90000 }, () => cookOut(async t => {
  await t.give({ stone_pickaxe: 1, oak_log: 12, cobblestone: 20, coal: 16, raw_iron: 24 }); await t.a.sword(t.io); assert.equal(t.has("stone_sword"), 1, t.logs.join("; "));
  await t.a.outfit(t.io); assert.deepEqual([5, 6, 7, 8].map(n => t.b.inventory.slots[n]?.name), ["iron_helmet", "iron_chestplate", "iron_leggings", "iron_boots"], t.logs.join("; ")); assert.deepEqual(t.asked, []);
}));
test("with enough for itself it hunts some more while the crew's storage is short of food, and not when it isn't", { timeout: 60000 }, async () => {
  for (const [short, more] of [[40, true], [0, false]]) await cookOut(async t => {
    await t.give({ bread: 20 }); for (let i = 0; i < 4; i++) t.w.spawnMob("hunter", "cow", new Vec3(11.5 + i, 65, 8.5 + i), "beef", 4); await new Promise(r => setTimeout(r, 400));
    await t.a.fill(t.io); assert.equal(t.has("beef") > 0, more, t.logs.join("; ")); assert.ok(t.has("beef") < 16 + 1);
  }, { crewFood: () => short, cooksAtBase: () => true });
});
