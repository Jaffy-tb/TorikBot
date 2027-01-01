// The rough plan before a long walk (shared/lookout.js), and long walks that use it.
const test = require("node:test"), assert = require("node:assert"), { Vec3 } = require("vec3");
const registry = require("prismarine-registry")("26.1"), Chunk = require("prismarine-chunk")(registry);
const { lookout } = require("../src/shared/lookout");
// Flat ground at y 64 (feet at 65), as far as the bot sees; paint(set, a, b) changes a chunk.
function land(paint = () => {}, { view = 4 } = {}) {
  const chunks = new Map(), v = new Vec3(0, 0, 0), bot = { registry, game: { minY: -64, height: 384 }, entity: { position: new Vec3(0.5, 65, 0.5) } };
  const put = (c, x, y, z, name) => { v.x = x & 15; v.y = y; v.z = z & 15; c.setBlockStateId(v, registry.blocksByName[name].defaultState); };
  const make = (a, b) => { const c = new Chunk({ minY: -64, worldHeight: 384 }); for (let x = a * 16; x < a * 16 + 16; x++) for (let z = b * 16; z < b * 16 + 16; z++) { put(c, x, 64, z, "stone"); paint((dy, name) => put(c, x, 64 + dy, z, name), x, z); } return c; };
  bot.world = { getColumn(a, b) { const p = bot.entity.position; if (Math.max(Math.abs(a - (Math.floor(p.x) >> 4)), Math.abs(b - (Math.floor(p.z) >> 4))) > view) return null; const k = `${a},${b}`; if (!chunks.has(k)) chunks.set(k, make(a, b)); return chunks.get(k); } };
  bot.stand = q => { bot.entity.position = new Vec3(q.x + 0.5, q.y, q.z + 0.5); };
  return bot;
}
const wall = (set, up = 4) => { for (let y = 1; y <= up; y++) set(y, "obsidian"); };
const bay = (set, x, z) => { if (x === 20 && Math.abs(z) <= 25 || Math.abs(z) === 25 && x >= 0 && x <= 20) wall(set); };

test("out of a bay and round it, not into it", async () => {
  const bot = land(bay), r = await lookout(bot).plan({ x: 50, y: null, z: 0 });
  assert.ok(r.whole); assert.ok(r.way.every(p => !(p.x === 20 && Math.abs(p.z) <= 25))); assert.ok(r.way.some(p => Math.abs(p.z) > 25)); assert.ok(r.way.length < 95, String(r.way.length));
});
test("one block up is a step, two are a wall, three down are fine and four aren't", async () => {
  const to = { x: 30, y: null, z: 0 };
  assert.ok((await lookout(land((set, x) => { if (x >= 10) set(1, "stone"); })).plan(to)).whole);
  assert.equal(await lookout(land((set, x) => { if (x >= 10) { set(1, "stone"); set(2, "stone"); } }, { view: 40 })).plan(to, { stop: (n => () => ++n > 400)(0) }), null);
  const high = land((set, x) => { if (x < 10) for (let y = 1; y <= 3; y++) set(y, "stone"); }); high.stand({ x: 0, y: 68, z: 0 });
  assert.equal((await lookout(high).plan(to)).way.at(-1).y, 65);
  const higher = land((set, x, z) => { if (Math.abs(x) < 10 && Math.abs(z) < 10) for (let y = 1; y <= 4; y++) set(y, "stone"); }); higher.stand({ x: 0, y: 69, z: 0 });
  assert.equal(await lookout(higher).plan(to), null);
});
test("never through lava, and round water where that is shorter", async () => {
  const lava = await lookout(land((set, x, z) => { if (x > 8 && x < 14 && z < 12) set(0, "lava"); })).plan({ x: 25, y: null, z: 0 });
  assert.ok(lava.way.every(p => !(p.x > 8 && p.x < 14 && p.z < 12)));
  const pond = await lookout(land((set, x, z) => { if (x > 5 && x < 25 && Math.abs(z) < 6) set(0, "water"); })).plan({ x: 30, y: null, z: 0 });
  assert.ok(pond.way.every(p => !p.wet));
});
test("places the walk's own rules keep out of, such as farms", async () => {
  const farm = b => b.position.x > 5 && b.position.x < 20 && Math.abs(b.position.z) < 10 ? 60 : 0;
  const r = await lookout(land()).plan({ x: 30, y: null, z: 0 }, { rules: [farm] });
  assert.ok(r.whole); assert.ok(r.way.every(p => !farm({ position: p })));
});
test("goes round where the exact walk didn't get past", async () => {
  const bot = land(), eyes = lookout(bot); eyes.avoid({ x: 10, y: 65, z: 0 });
  assert.ok((await eyes.plan({ x: 30, y: null, z: 0 })).way.every(p => Math.abs(p.x - 10) > 2 || Math.abs(p.z) > 2));
});
test("remembers a wall whose chunks are gone, so it doesn't go back and forth", async () => {
  // A wall far longer than the bot sees, open only far to the sides.
  const bot = land((set, x, z) => { if (x === 40 && Math.abs(z) < 90) wall(set); }, { view: 2 }), eyes = lookout(bot), to = { x: 60, y: null, z: 0 }; let far = 0;
  for (let n = 0; n < 40; n++) { const r = await eyes.plan(to); assert.ok(r); bot.stand(r.way[Math.min(35, r.way.length - 1)]); far += Math.min(35, r.way.length - 1); if (r.whole && r.way.length <= 36) break; }
  assert.ok(bot.entity.position.x > 40, String(bot.entity.position)); assert.ok(far < 340, String(far));
});
test("shut in: no plan, and quickly", async () => {
  assert.equal(await lookout(land((set, x, z) => { if (Math.max(Math.abs(x), Math.abs(z)) === 6) wall(set); })).plan({ x: 50, y: null, z: 0 }), null);
});
test("a real bot walks round a bay instead of into it", { timeout: 60000 }, async t => {
  const { createWorld, everydayRules } = require("./support/walk-world"), { hike } = require("../src/shared/hike");
  const w = await createWorld({ size: 5, build: ({ fill }) => { fill([-70, 64, -70], [70, 64, 70], "stone"); fill([20, 65, -20], [20, 68, 20], "obsidian"); fill([-5, 65, -20], [20, 68, -20], "obsidian"); fill([-5, 65, 20], [20, 68, 20], "obsidian"); } });
  t.after(() => w.close());
  const bot = await w.join("walker", new Vec3(0.5, 65, 0.5)); bot.pathfinder.setMovements(everydayRules(bot));
  const mine = bot.pathfinder.movements, said = []; (bot.torikWalking ||= {}).log = (level, text) => said.push(text);
  const r = await hike(bot, { x: 50, y: null, z: 0 }, { quiet: 1000 });
  assert.deepEqual(r, { ok: true }); const p = w.players.get("walker"); assert.ok(p.walked < 120, `walked ${Math.round(p.walked)}`); assert.equal(bot.pathfinder.movements, mine);
  assert.match(said.filter(t => /Long walk/.test(t)).join("|"), /^Long walk of 50 blocks: arrived after \d+ s$/);   // one line, no places
});
