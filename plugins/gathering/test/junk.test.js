// What goes home and what stays at the mine, with a real bot on the small server.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Vec3 } = require("vec3");
const { createWorld } = require("./support/server");
const { loadPlugin, until } = require("./support/plugin");
const T = { timeout: 120000 };
const HOME = new Vec3(-80, 65, -80), CHEST = { x: -78, y: 65, z: -80 };
const nap = ms => new Promise(r => setTimeout(r, ms));
async function run(world, cfg = {}, more = {}) {
  const box = Array(27).fill(null), { build = () => {}, ...rest } = world;
  const w = await createWorld({ size: 6, home: HOME, chests: { "-78,65,-80": box }, ...rest, build: k => { k.set(-78, 65, -80, "chest"); build(k); } });
  const p = loadPlugin({ jobs: { 1: { resources: ["diamond"], homeCommand: "/home", dumpChests: [CHEST], fortuneCombine: false, explore: false, keepBlocks: 0, ...cfg } }, running: { 1: true }, shared: more.shared });
  if (more.trash) p.put("storage_trash", more.trash);
  p.join(w.bot);
  const inBox = () => { const c = {}; for (const i of box) if (i) c[i.name] = (c[i.name] || 0) + i.count; return c; };
  return { w, p, inBox, carried: n => w.slots.reduce((s, i) => s + (i?.name === n ? i.count : 0), 0), end: async () => { await p.close(); w.close(); } };
}
const pocket = ({ set }) => { set(8, 55, 8, "air"); set(8, 56, 8, "air"); };
const LOAD = [[36, "iron_pickaxe"], [10, "cobbled_deepslate", 64], [11, "cobbled_deepslate", 64], [12, "tuff", 40], [13, "flint", 3], [14, "diamond", 9], [15, "raw_gold", 7]];

test("shut in by rock it makes room, throws the junk away and takes only the rest home", T, async () => {
  const { w, p, inBox, end } = await run({ spawn: new Vec3(8, 55, 8), items: LOAD, build: pocket });
  await until(() => p.job(), 5000); await nap(3000); p.shared.gathering.goHome(1);
  await until(() => inBox().diamond === 9, 60000, "the haul at home"); await nap(1500);
  assert.deepEqual(inBox(), { diamond: 9 }); assert.ok(w.log.tossed >= 171); assert.ok(w.log.broken.length <= 12, `${w.log.broken.length} broken`); await end();
});
test("junk it couldn't throw away stays out of the chest and is thrown away once it is out again", T, async () => {
  const { w, p, inBox, carried, end } = await run({ spawn: new Vec3(8, 55, 8), items: LOAD, rtp: () => new Vec3(50, 65, 50), build: ({ set, fill }) => { fill([5, 53, 5], [11, 59, 11], "bedrock"); pocket({ set }); } }, { where: "here" });
  await until(() => p.job(), 5000); await nap(3000); await p.call("PUT", "/gathering/1/config", { where: "rtp" }); await nap(3000);
  p.shared.gathering.goHome(1);
  await until(() => inBox().diamond === 9, 60000, "the haul at home"); await nap(1500); assert.deepEqual(inBox(), { diamond: 9 });
  await until(() => carried("cobbled_deepslate") === 0, 60000, "the junk to go"); assert.ok(w.log.tossed >= 171); assert.deepEqual(inBox(), { diamond: 9 }); await end();
});
test("switched to take other finds home: stone storage is short of comes home, up to what is missing; what it would trash doesn't", T, async () => {
  const stock = { cobbled_deepslate: 4950, raw_gold: 900 };
  const { p, inBox, end } = await run({ spawn: new Vec3(8, 55, 8), items: LOAD, build: pocket }, { onlyWanted: false }, {
    shared: { storage: { totals: n => stock[n] || 0 } }, trash: { enabled: true, rules: [{ match: "plain", name: "cobbled_deepslate", keep: 5000 }, { match: "plain", name: "raw_gold", keep: 640 }] } });
  await until(() => p.job(), 5000); await nap(3000); p.shared.gathering.goHome(1);
  await until(() => inBox().diamond === 9, 60000, "the haul at home"); await nap(1500);
  assert.deepEqual(inBox(), { cobbled_deepslate: 64, diamond: 9 }); await end();
});
test("a pack full of junk in a shaft costs no trip home", T, async () => {
  const items = [[36, "iron_pickaxe"], ...Array.from({ length: 35 }, (_, i) => [i < 27 ? 9 + i : 10 + i, "cobbled_deepslate", 64])];
  const { w, p, carried, end } = await run({ spawn: new Vec3(8, 55, 8), items, build: ({ set }) => { pocket({ set }); set(16, 55, 8, "diamond_ore"); } });
  await until(() => w.log.broken.includes("diamond_ore"), 60000, "the ore"); await nap(1000);
  assert.ok(!w.log.chat.includes("/home")); assert.ok(carried("cobbled_deepslate") < 64, `${carried("cobbled_deepslate")} left`); assert.ok(p.job()); await end();
});
test("where it can't dig at all it moves on instead of trying every ore in turn", T, async () => {
  let n = 0; const ores = Array.from({ length: 20 }, (_, i) => [-12 + i, 40, -8 + i]);
  const { p, end } = await run({ spawn: new Vec3(-60, 65, 60), items: [[36, "iron_pickaxe"]], rtp: () => { n++; return new Vec3(n > 1 ? 50 : 8, 65, n > 1 ? 50 : 8); }, build: ({ set, fill }) => { fill([-30, 62, -30], [46, 64, 46], "bedrock"); for (const o of ores) set(...o, "diamond_ore"); } }, { where: "rtp" });
  await until(() => n >= 2, 100000, "moving on"); const t = p.logs.map(l => l.text);
  assert.ok(t.some(x => /no way to dig to anything here, leaving: in air, on bedrock/.test(x)), t.join("|")); assert.ok(t.some(x => /of 12 ways open, the others: .*bedrock can't be dug/.test(x)), t.join("|")); assert.ok(t.filter(x => /giving up on/.test(x)).length < 4, t.join("|")); await end();
});
test("a crowd of mobs around it doesn't make it refuse every ore", T, async () => {
  const { w, p, end } = await run({ spawn: new Vec3(8, 50, 8), items: [[36, "diamond_pickaxe"]], build: ({ set, fill }) => { fill([4, 50, 4], [12, 53, 12], "cave_air"); for (let i = 0; i < 6; i++) set(20 + i * 2, 45, 8 + i, "diamond_ore"); } });
  for (let i = 0; i < 9; i++) {
    const mob = { id: 900 + i, name: "zombie", type: "hostile", position: w.bot.entity.position.offset(2, 0, 0), velocity: new Vec3(0, 0, 0), width: 0.6, height: 1.9, metadata: [] };
    w.bot.entities[mob.id] = mob; w.bot.emit("entitySpawn", mob);
  }
  const t = setInterval(() => { for (let i = 0; i < 9; i++) w.bot.entities[900 + i].position = w.bot.entity.position.offset(Math.cos(i * 2) * 2.2, 0, Math.sin(i * 2) * 2.2); }, 100);
  await until(() => w.log.broken.filter(n => n === "diamond_ore").length >= 3, 60000, "three ores"); clearInterval(t);
  assert.ok(!p.logs.some(l => /no safe way/.test(l.text))); await end();
});
test("trash rules left behind by a removed storage plugin don't count", T, async () => {
  const { p, inBox, end } = await run({ spawn: new Vec3(8, 55, 8), items: LOAD, build: pocket }, { onlyWanted: false }, {
    shared: { storage: { basic: true, totals: () => 900 } }, trash: { enabled: true, rules: [{ match: "plain", name: "raw_gold", keep: 0 }] } });
  await until(() => p.job(), 5000); await nap(3000); p.shared.gathering.goHome(1);
  await until(() => inBox().diamond === 9, 60000, "the haul at home"); await nap(1500); assert.deepEqual(inBox(), { diamond: 9, raw_gold: 7 }); await end();
});
test("doesn't walk back over what it threw away", T, async () => {
  const items = [[36, "diamond_pickaxe"], ...Array.from({ length: 26 }, (_, i) => [9 + i, "cobbled_deepslate", 64])];
  // The only open side leads to the ore, so that is the way it has to go next.
  const { w, end } = await run({ spawn: new Vec3(8, 50, 8), items, build: ({ set, fill }) => { fill([8, 50, 8], [14, 51, 8], "air"); set(24, 50, 8, "diamond_ore"); } });
  await until(() => w.log.broken.includes("diamond_ore"), 60000, "the ore"); await nap(1000);
  assert.ok(w.log.throws >= 26); assert.equal(w.log.back, 0); await end();
});
test("an ore with a creeper beside it waits; the other one is mined", T, async () => {
  const { w, p, end } = await run({ spawn: new Vec3(8, 50, 8), items: [[36, "diamond_pickaxe"]], build: ({ set }) => { set(8, 50, 8, "air"); set(8, 51, 8, "air"); set(18, 50, 8, "diamond_ore"); set(-14, 50, 8, "diamond_ore"); } });
  const mob = { id: 700, name: "creeper", type: "hostile", position: new Vec3(20, 50, 8), velocity: new Vec3(0, 0, 0), width: 0.6, height: 1.7, metadata: [] }; w.bot.entities[700] = mob; w.bot.emit("entitySpawn", mob);
  await until(() => w.get(-14, 50, 8) === "air", 60000, "the far ore"); assert.equal(w.get(18, 50, 8), "diamond_ore"); assert.equal((await p.job()).escapes, 0);
  delete w.bot.entities[700]; w.bot.emit("entityGone", mob); await until(() => w.get(18, 50, 8) === "air", 60000, "the other ore"); await end();
});
// Single items the bot itself put into empty slots, to keep junk out, and then another kind of tree.
const SPLIT = [[36, "diamond_axe"], ...Array.from({ length: 20 }, (_, i) => [9 + i, "cherry_log", 1]), [29, "cherry_log", 33], [30, "cherry_log", 44]];
const grove = ({ fill }) => { for (let x = 11; x <= 23; x += 3) for (let z = 2; z <= 14; z += 3) fill([x, 65, z], [x, 68, z], "spruce_log"); };
test("a bag split up into single logs of another kind is merged, and the work goes on", T, async () => {
  const { w, p, carried, end } = await run({ items: [...SPLIT, ...[31, 32, 33, 34, 35, 37, 38, 39, 40, 41, 42, 43, 44].map(s => [s, "oak_log", 64])], build: grove }, { resources: ["wood"], where: "here" });
  await until(() => carried("spruce_log") >= 20, 60000, "20 spruce logs in the bag");
  assert.equal(carried("cherry_log"), 97); assert.ok(!w.log.chat.includes("/home")); await end();
});
test("a bag with room only for other kinds of logs goes home", T, async () => {
  const { w, inBox, end } = await run({ items: [[36, "diamond_axe"], [9, "cherry_log", 30], ...[...Array(35).keys()].map(i => i + 10).filter(s => s !== 36).map(s => [s, "oak_log", 64])], build: grove }, { resources: ["wood"], where: "here" });
  await until(() => inBox().cherry_log === 30 || w.log.chat.includes("/home"), 60000, "the trip home"); await end();
});
test("the same for ores: iron that could still be stacked is no room for diamonds", T, async () => {
  const { w, end } = await run({ spawn: new Vec3(8, 55, 8), items: [[36, "iron_pickaxe"], [9, "raw_iron", 30], ...[...Array(35).keys()].map(i => i + 10).filter(s => s !== 36).map(s => [s, "diamond", 64])], build: k => { pocket(k); k.fill([10, 55, 8], [12, 55, 8], "diamond_ore"); } }, { resources: ["diamond", "iron"], where: "here" });
  await until(() => w.log.chat.includes("/home"), 60000, "the trip home"); await end();
});
const FINDS = [[36, "iron_pickaxe"], [9, "coal", 40], [10, "raw_iron", 30], [11, "emerald", 4], [12, "bone", 6], [13, "gunpowder", 5], [14, "cobbled_deepslate", 64], [15, "cobbled_deepslate", 64], [16, "string", 3], [17, "diamond", 12], [18, "bread", 9]];
test("set to diamonds, only diamonds go into the chest, though storage is short of other things", T, async () => {
  const { p, inBox, carried, end } = await run({ spawn: new Vec3(8, 55, 8), items: FINDS, build: pocket }, { keepBlocks: 64, dropUnwanted: "off" }, {
    shared: { storage: { totals: () => 0 } }, trash: { enabled: true, rules: [{ match: "plain", name: "cobbled_deepslate", keep: 50000 }] } });
  await until(() => p.job(), 5000); await nap(3000); p.shared.gathering.goHome(1);
  await until(() => inBox().diamond === 12, 60000, "the haul at home"); await nap(2000);
  assert.deepEqual(inBox(), { diamond: 12 }); assert.equal(carried("bread"), 9); assert.equal(carried("cobbled_deepslate"), 64); await end();
});
test("a request brings home the item asked for and what the bot already had, nothing else", { timeout: 180000 }, async () => {
  const { w, p, inBox, end } = await run({ spawn: new Vec3(8, 55, 8), items: FINDS, rtp: () => new Vec3(50, 65, 50), build: k => { pocket(k); k.fill([52, 65, 50], [54, 66, 50], "coal_ore"); k.fill([52, 65, 53], [53, 66, 53], "iron_ore"); k.fill([49, 65, 53], [50, 66, 53], "diamond_ore"); } }, { resources: ["diamond"] });
  await until(() => p.job(), 5000); await nap(1500);
  const r = await p.shared.gathering.collect(1, { item: "coal", count: 5 }); assert.ok(r.ok, r.message); await nap(1500);
  const { coal, diamond, ...rest } = inBox(); assert.ok(coal >= 45, `${coal} coal, ${p.lines.map(l => l.text).join(" | ")}, ${JSON.stringify(r)}`); assert.equal(diamond, 12); assert.deepEqual(rest, {}); await end();
});
test("shut in with a full bag and nothing to throw it into, no junk gets into the chest", T, async () => {
  const { w, p, inBox, carried, end } = await run({ spawn: new Vec3(8, 55, 8), items: [[36, "iron_pickaxe"], [9, "diamond", 7], ...Array.from({ length: 34 }, (_, i) => [i < 26 ? 10 + i : 11 + i, i % 2 ? "raw_gold" : "tuff", 64])], build: ({ set, fill }) => { fill([5, 53, 5], [11, 59, 11], "bedrock"); pocket({ set }); } }, { where: "here" });
  await until(() => p.job(), 5000); await nap(2000); p.shared.gathering.goHome(1);
  await until(() => inBox().diamond === 7, 60000, "the haul at home"); await nap(1500); assert.deepEqual(inBox(), { diamond: 7 }); await end();
});
const JUNK_BAG = [[36, "iron_pickaxe"], [9, "diamond", 7], ...Array.from({ length: 34 }, (_, i) => [i < 26 ? 10 + i : 11 + i, i % 2 ? "raw_gold" : "tuff", 64])];
const cell = ({ fill, set }) => { fill([5, 53, 5], [11, 59, 11], "bedrock"); pocket({ set }); };
test("a bag full of junk is thrown away at the next place, not carried home again and again", T, async () => {
  const { w, p, inBox, carried, end } = await run({ spawn: new Vec3(8, 55, 8), items: JUNK_BAG, build: cell, rtp: () => new Vec3(50, 65, 50) }, { where: "rtp" });
  await until(() => p.job(), 5000); p.shared.gathering.goHome(1);
  await until(() => inBox().diamond === 7, 60000, "the haul at home");
  await until(() => carried("tuff") + carried("raw_gold") === 0, 90000, "the junk thrown away");
  assert.deepEqual(inBox(), { diamond: 7 }); assert.ok(w.log.chat.filter(c => c === "/home").length <= 1); await end();
});
test("junk goes into the chest only when it couldn't be thrown away anywhere", { timeout: 240000 }, async () => {
  let n = 0;
  const { w, p, inBox, end } = await run({ spawn: new Vec3(50, 65, 50), items: [...JUNK_BAG.filter(i => i[1] !== "diamond"), [9, "tuff", 64]], rtp: () => new Vec3([8, 40, 72][n % 3], 55, [8, 40][n++ % 2]),
    build: k => { for (const x of [8, 40, 72]) for (const z of [8, 40]) { k.fill([x - 3, 53, z - 3], [x + 3, 59, z + 3], "bedrock"); k.set(x, 55, z, "air"); k.set(x, 56, z, "air"); } } }, { where: "rtp" });
  await until(() => p.logs.some(l => /trip home \(inventory full/.test(l.text)), 200000, "the trip home");
  assert.ok(n >= 4, `${n} places`); assert.equal(w.log.chat.filter(c => c === "/home").length, 1);
  assert.ok(inBox().tuff > 0); await end();
});
test("one diamond goes into every free slot as soon as there are enough", T, async () => {
  const { w, carried, end } = await run({ spawn: new Vec3(50, 65, 50), items: [[36, "iron_pickaxe"], [9, "diamond", 60], [10, "tuff", 5]] }, { where: "here" });
  await until(() => w.slots.filter(i => i?.name === "diamond").length >= 32, 30000, "a diamond in every slot");
  await until(() => carried("diamond") === 60, 5000, "the rest put back"); await end();
});
test("throws a bag full of junk away in a one-wide shaft in the rock", T, async () => {
  const { w, p, carried, end } = await run({ spawn: new Vec3(8, 52, 8), items: JUNK_BAG, build: k => { k.fill([8, 52, 8], [8, 64, 8], "air"); } }, { where: "here" });
  await until(() => carried("tuff") + carried("raw_gold") === 0, 60000, "the junk thrown away");
  assert.ok(!w.log.chat.includes("/home")); assert.equal(carried("diamond"), 7); await end();
});
test("throws a bag full of junk away in a one-wide shaft, mining only what can be seen", T, async () => {
  const { w, p, carried, end } = await run({ spawn: new Vec3(8, 52, 8), items: JUNK_BAG, build: k => { k.fill([8, 52, 8], [8, 64, 8], "air"); } }, { where: "here", mineMode: "legit" });
  await until(() => carried("tuff") + carried("raw_gold") === 0, 60000, "the junk thrown away");
  assert.ok(!w.log.chat.includes("/home")); assert.equal(carried("diamond"), 7); await end();
});
test("throws a bag full of junk away in a one-wide shaft with gravel on all sides", T, async () => {
  const { w, p, carried, end } = await run({ spawn: new Vec3(8, 52, 8), items: JUNK_BAG, build: k => { k.fill([8, 52, 8], [8, 64, 8], "air"); for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) k.fill([8 + 2 * x, 51, 8 + 2 * z], [8 + 2 * x, 62, 8 + 2 * z], "gravel"); } }, { where: "here" });
  await until(() => carried("tuff") + carried("raw_gold") === 0, 60000, "the junk thrown away");
  assert.ok(!w.log.chat.includes("/home")); assert.equal(carried("diamond"), 7); await end();
});
test("goes home after a close call with a lot on board, not with a little", T, async () => {
  for (const [count, trips] of [[5, 0], [60, 1]]) {
    const { w, p, inBox, end } = await run({ spawn: new Vec3(50, 65, 50), items: [[36, "iron_pickaxe"], ...[9, 10, 11, 12, 13].map(s => [s, "diamond", count])] }, { where: "here", healthThreshold: 8 });
    await until(() => p.job(), 5000); await nap(6000); w.health(6); await nap(1500); w.health(20); await nap(9000);
    assert.equal(p.lines.filter(l => /going home: a close call with 300 items/.test(l.text)).length, trips); assert.equal(inBox().diamond || 0, trips * 300); await end();
  }
});
test("throws its junk away although the server still has something on the pointer that the bot doesn't know of", T, async () => {
  const { w, p, carried, end } = await run({ spawn: new Vec3(50, 65, 50), items: JUNK_BAG }, { where: "here" });
  w.onPointer("stick", 3, true); await until(() => carried("tuff") + carried("raw_gold") === 0, 40000, "the junk thrown away");
  assert.equal(carried("diamond"), 7); assert.ok(!w.log.chat.includes("/home")); await end();
});
test("throws its junk away although something hangs on the pointer and no slot is free for it", T, async () => {
  const { w, p, carried, end } = await run({ spawn: new Vec3(50, 65, 50), items: JUNK_BAG }, { where: "here" });
  w.onPointer("stick", 3); await until(() => carried("tuff") + carried("raw_gold") === 0, 40000, "the junk thrown away");
  assert.equal(carried("diamond"), 7); assert.ok(!w.log.chat.includes("/home")); await end();
});
test("still falling after digging the block below, it makes the gap where it lands", T, async () => {
  const { w, p, carried, end } = await run({ spawn: new Vec3(8, 55, 8), items: [[36, "iron_pickaxe"], [9, "stone_shovel"]], build: k => { k.fill([8, 55, 8], [8, 62, 8], "air"); k.set(8, 54, 8, "diamond_ore"); } }, { where: "here" });
  w.bot.once("playerCollect", () => {
    for (let s = 10; s < 45; s++) if (s !== 36) w.slots[s] = new w.Item(w.registry.itemsByName[s % 2 ? "raw_gold" : "tuff"].id, 64);
    w.sendSlots(); w.teleport(new Vec3(8, 61, 8));   // a longer fall than one block, so that it is sure to be in the air
  });
  await until(() => carried("tuff") > 0, 20000, "the junk"); await until(() => carried("tuff") + carried("raw_gold") === 0, 40000, "the junk thrown away");
  assert.ok(!p.logs.some(l => /no side is open far enough/.test(l.text)), p.logs.map(l => l.text).join(" | ")); await end();
});
