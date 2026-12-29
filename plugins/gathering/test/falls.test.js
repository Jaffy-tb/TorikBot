// Never down a height that hurts, with a real bot on the small server, which counts falls.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Vec3 } = require("vec3");
const { createWorld } = require("./support/server");
const { loadPlugin, until } = require("./support/plugin");
const T = { timeout: 130000 };
const nap = ms => new Promise(r => setTimeout(r, ms));
const HOME = new Vec3(-80, 65, -80), CHEST = { x: -78, y: 65, z: -80 };
async function run(world, cfg) {
  const box = Array(27).fill(null), { build = () => {}, ...rest } = world;
  const w = await createWorld({ size: 6, fallDamage: true, home: HOME, chests: { "-78,65,-80": box }, ...rest, build: k => { k.set(-78, 65, -80, "chest"); build(k); } });
  const p = loadPlugin({ jobs: { 1: { homeCommand: "/home", dumpChests: [CHEST], fortuneCombine: false, where: "here", ...cfg } }, running: { 1: true } });
  p.join(w.bot);
  const inBox = n => box.reduce((s, i) => s + (i?.name === n ? i.count : 0), 0);
  const unhurt = () => { assert.ok(!w.log.falls.some(f => f > 3.3), `fell ${w.log.falls.join(", ")}`); assert.equal(w.log.health, 20); };
  return { w, p, inBox, unhurt, end: async () => { await p.close(); w.close(); } };
}
// A thick tree with a roof of leaves every few blocks, each a little wider than the one above.
const tower = (k, x, z, h, every) => {
  k.fill([x, 65, z], [x + 1, 65 + h, z + 1], "spruce_log");
  for (let y = 65 + every; y <= 66 + h; y += every) {
    const r = 2 + Math.round((65 + h - y) / every * 2);
    for (let dx = -r; dx <= r + 1; dx++) for (let dz = -r; dz <= r + 1; dz++) if (k.get(x + dx, y, z + dz) === "air") k.set(x + dx, y, z + dz, "spruce_leaves");
  }
};

test("doesn't cut the log it stands on when there is nothing below", T, async () => {
  const { w, unhurt, end } = await run({ spawn: new Vec3(8, 96, 8), items: [[36, "diamond_axe"]],
    build: k => { k.fill([8, 95, 8], [12, 95, 8], "oak_log"); k.fill([13, 65, 8], [13, 95, 8], "oak_log"); k.fill([12, 96, 8], [13, 96, 8], "oak_leaves"); } }, { resources: ["wood"] });
  await until(() => w.log.broken.includes("oak_log"), 30000, "some wood"); await nap(20000);
  unhurt(); await end();
});
test("mines ore over a cave from beside it", T, async () => {
  const { w, unhurt, end } = await run({ spawn: new Vec3(8, 60, 8), items: [[36, "iron_pickaxe"], [37, "cobblestone", 64]],
    build: k => { k.fill([4, 42, 4], [12, 58, 12], "air"); k.fill([8, 60, 8], [8, 61, 8], "air"); k.set(8, 59, 8, "diamond_ore"); } }, { resources: ["diamond"] });
  await until(() => w.log.broken.includes("diamond_ore"), 30000, "the ore"); await nap(3000);
  unhurt(); await end();
});
test("comes down a very tall tree without one fall that hurts", T, async () => {
  const { w, unhurt, end } = await run({ spawn: new Vec3(8, 103, 8), items: [[36, "diamond_axe"]], build: k => tower(k, 8, 8, 36, 9) }, { resources: ["diamond"], explore: false });
  await until(() => w.log.pos.y < 67, 120000, "the ground");
  unhurt(); await end();
});
test("in a tree with a full bag it goes home without getting hurt", T, async () => {
  const { w, inBox, unhurt, end } = await run({ spawn: new Vec3(8, 103, 8), items: [[36, "diamond_axe"], [37, "cobblestone", 64], ...Array.from({ length: 34 }, (_, i) => [i < 27 ? 9 + i : 11 + i, i < 22 ? "birch_log" : "spruce_log", 64])],
    build: k => tower(k, 8, 8, 36, 9) }, { resources: ["wood"] });
  await until(() => inBox("birch_log") > 0, 60000, "the wood at home"); unhurt(); await end();
});
test("split stacks that leave no room are joined within a minute or so", T, async () => {
  const { w, unhurt, end } = await run({ spawn: new Vec3(8, 65, 8), items: [[36, "diamond_axe"], ...Array.from({ length: 35 }, (_, i) => [i < 27 ? 9 + i : 10 + i, i < 33 ? "birch_log" : "dark_oak_log", 40])] }, { resources: ["wood"], explore: false });
  await until(() => w.slots.filter(i => i?.name === "birch_log").length <= 22, 90000, "joined stacks"); unhurt(); await end();
});
