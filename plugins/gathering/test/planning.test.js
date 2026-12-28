// The quick answers route planning gets: always those of the world as it is now.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Vec3 } = require("vec3");
const { Movements, goals } = require("mineflayer-pathfinder");
const { createWorld } = require("./support/server");
const { createLegs, createFoes } = require("../src/legs");
const { createTerrain, isTreeBlock } = require("../src/terrain");
const { createRun } = require("../src/run");
const T = { timeout: 60000 }, nextTurn = () => new Promise(setImmediate);

async function setUp(world = {}) {
  const w = await createWorld(world), { bot } = w, base = { near: () => false };
  const terrain = createTerrain(bot), foes = createFoes(bot);
  const legs = createLegs({ bot, run: createRun(), cfg: { avoidDanger: true }, goals, Movements, terrain, foes, noEdits: p => base.near(p) });
  let rules; const { setMovements } = bot.pathfinder; bot.pathfinder.setMovements = m => { rules ??= m; setMovements(m); };
  legs.forbidden(new Vec3(8, 65, 8)); bot.pathfinder.setMovements = setMovements;
  const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z), false);
  const put = (x, y, z, name) => bot.world.setBlockStateId(new Vec3(x, y, z), bot.registry.blocksByName[name].defaultState);
  return { w, bot, terrain, foes, base, put, step: (...p) => rules.exclusionStep(at(...p)), dig: (...p) => rules.exclusionBreak(at(...p)) };
}

test("new lava or water next to a route counts from the next turn on", T, async () => {
  const s = await setUp();
  assert.equal(s.step(12, 65, 12), 0); assert.equal(s.dig(12, 60, 12), 0); assert.equal(s.dig(20, 60, 20), 0);
  await s.put(13, 65, 12, "lava"); await s.put(12, 61, 12, "water"); await s.put(20, 57, 20, "lava"); await nextTurn();
  assert.ok(s.step(12, 65, 12) >= 100); assert.ok(s.dig(12, 60, 12) >= 100); assert.ok(s.dig(20, 60, 20) >= 100, "lava three below");
  await s.put(13, 65, 12, "air"); await s.put(12, 61, 12, "stone"); await nextTurn();
  assert.equal(s.step(12, 65, 12), 0); assert.equal(s.dig(12, 60, 12), 0); s.w.close();
});
test("a mob that comes closer is noticed during a long search", T, async () => {
  const s = await setUp(), mob = { name: "zombie", type: "hostile", position: new Vec3(40, 65, 40) };
  s.bot.emit("entitySpawn", mob); s.foes.refresh(); assert.equal(s.step(12, 65, 12), 0);
  mob.position = new Vec3(13, 65, 12); await new Promise(r => setTimeout(r, 300));
  const close = s.step(12, 65, 12); assert.ok(close > 0);
  s.bot.emit("entityGone", mob); await new Promise(r => setTimeout(r, 300)); assert.equal(s.step(12, 65, 12), 0); s.w.close();
});
test("the base area counts as soon as it is known", T, async () => {
  const s = await setUp(); assert.equal(s.dig(12, 60, 12), 0);
  s.base.near = p => p.distanceTo(new Vec3(12, 60, 12)) < 5; await nextTurn();
  assert.ok(s.dig(12, 60, 12) >= 100); assert.equal(s.dig(30, 60, 30), 0); s.w.close();
});
test("two bots in one turn don't get each other's answers", T, async () => {
  const a = await setUp(), b = await setUp({ build: ({ set }) => { set(13, 65, 12, "lava"); set(12, 61, 12, "lava"); } });
  for (let i = 0; i < 3; i++) {
    assert.equal(a.step(12, 65, 12), 0); assert.ok(b.step(12, 65, 12) >= 100);
    assert.equal(a.dig(12, 60, 12), 0); assert.ok(b.dig(12, 60, 12) >= 100);
  }
  a.w.close(); b.w.close();
});
test("the quick answers match the blocks themselves, also underwater, in trees and outside the loaded world", T, async () => {
  const s = await setUp({ build: ({ fill }) => { fill([2, 60, 2], [5, 64, 5], "water"); fill([10, 50, 10], [14, 52, 14], "lava"); fill([20, 65, 20], [20, 69, 20], "oak_log"); fill([18, 69, 18], [22, 71, 22], "oak_leaves"); } });
  let checked = 0;
  for (let x = -2; x < 26; x++) for (let z = -2; z < 26; z++) for (let y = 48; y < 73; y += 1) {
    const b = s.bot.blockAt(new Vec3(x, y, z), false), bits = s.terrain.look(x, y, z);
    assert.equal(!!(bits & 1), s.terrain.isWater(b)); assert.equal(!!(bits & 2), s.terrain.isLava(b)); assert.equal(!!(bits & 4), isTreeBlock(b.name)); checked++;
  }
  assert.ok(checked > 19000); assert.equal(s.terrain.look(5000, 60, 5000), 8); assert.equal(s.bot.blockAt(new Vec3(5000, 60, 5000)), null); s.w.close();
});
