// A mob that keeps hitting while nobody fights for the bot: it gets out of reach, also when each
// blow is small and also while it waits for its health.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Vec3 } = require("vec3");
const { createWorld } = require("./support/server");
const { loadPlugin } = require("./support/plugin");
const zombie = require("./support/zombie");
const T = { timeout: 90000 }, nap = ms => new Promise(r => setTimeout(r, ms));
const PICK = [36, "iron_pickaxe"], BLOCKS = [38, "cobblestone", 30];

async function attacked({ build, items = [PICK, BLOCKS], at, health = 12, name = "zombie", shared }) {
  const w = await createWorld({ physics: true, fallDamage: true, spawn: new Vec3(8, 50, 8), items, build });
  const p = loadPlugin({ jobs: { 1: { fortuneCombine: false, homeCommand: "", resources: ["diamond"], where: "here", explore: false } }, running: { 1: true }, shared });
  p.join(w.bot); await nap(2000); w.health(health); if (health < 8) await nap(1000);
  const mob = zombie(w, at, { name }), end = Date.now() + 25000;
  let late = 0; while (Date.now() < end && w.log.health > 0) { await nap(100); if (Date.now() < end - 10000) late = mob.hits; }
  const out = { health: w.log.health, hits: mob.hits, after: mob.hits - late, pos: w.log.pos.clone(), get: w.get, log: w.log };
  mob.stop(); await p.close(); w.close(); return out;
}
const shaft = k => k.fill([8, 50, 8], [8, 64, 8], "air"), room = k => k.fill([5, 50, 5], [12, 52, 12], "air"), tunnel = k => k.fill([-10, 50, 8], [20, 51, 8], "air");
const lives = r => { assert.ok(r.health > 0, `died after ${r.hits} hits`); assert.equal(r.after, 0, `still being hit (${r.hits} times, health ${r.health})`); };

test("at the bottom of its shaft it climbs out of a zombie's reach", T, async () => {
  const r = await attacked({ build: shaft, at: new Vec3(8.5, 50, 8.5) }); lives(r); assert.ok(r.pos.y >= 52.9, `at ${r.pos.y}`);
});
test("also when it was already waiting for its health", T, async () => {
  const r = await attacked({ build: shaft, at: new Vec3(8.5, 50, 8.5), health: 6 }); lives(r); assert.ok(r.pos.y >= 52.9, `at ${r.pos.y}`);
});
test("without blocks on board it digs the few it needs", T, async () => {
  const r = await attacked({ build: room, at: new Vec3(11.5, 50, 8.5), items: [PICK] }); lives(r); assert.ok(r.log.broken.length >= 3);
});
test("from a mob that climbs it runs and shuts itself in", T, async () => {
  const r = await attacked({ build: tunnel, at: new Vec3(11.5, 50, 8.5), name: "spider" }); lives(r);
  const c = r.pos.floored(); for (const x of [-1, 1]) assert.equal(r.get(c.x + x, c.y, c.z), "cobblestone");
});
test("stands its ground while Combat fights for it", T, async () => {
  const r = await attacked({ build: room, at: new Vec3(11.5, 50, 8.5), shared: { combat: { isFighting: () => true, isEscaping: () => false } }, health: 20 });
  assert.ok(Math.hypot(r.pos.x - 8.5, r.pos.z - 8.5) < 3 && r.pos.y < 51, `went to ${r.pos}`); assert.equal(r.log.placed || 0, 0);
});
