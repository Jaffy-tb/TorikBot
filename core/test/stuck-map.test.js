// The blocks around a chest nobody could get to, kept for a look later (shared/stuck-map.js).
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("fs"), os = require("os"), path = require("path");
const { createWorld, everydayRules, Vec3 } = require("./support/walk-world");
const map = require("../src/shared/stuck-map");

test("kept as differences from the chest, at most once in 6 hours per chest, 12 files", { timeout: 30000 }, async t => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "stuck-")), "maps"); t.after(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));
  const w = await createWorld({ size: 3, build: ({ fill }) => { fill([-40, 64, -40], [40, 64, 40], "stone"); fill([12, 66, 3], [12, 66, 3], "chest"); fill([5, 65, 0], [5, 67, 0], "white_stained_glass"); } });
  t.after(() => w.close());
  const bot = await w.join("opener", new Vec3(0.5, 65, 0.5)), m = everydayRules(bot); m.exclusionAreasStep.push(b => b.position.x === 7 ? 60 : 0); bot.pathfinder.setMovements(m);
  let clock = 0; const go = (goal = { x: 12, y: 66, z: 3 }) => map.save(bot, { goal, why: "12, 66, 3: no path" }, { dir, now: () => clock }); map._reset();
  const file = await go(); assert.ok(file); const raw = map.read(path.join(dir, file));
  assert.deepEqual(raw.from, { x: -11.5, y: -1, z: -2.5 }); assert.equal(raw.why, "(a place): no path");
  assert.equal(raw.names[raw.state(0, 0, 0)], "chest"); assert.equal(raw.names[raw.state(-7, 0, -3)], "white_stained_glass"); assert.equal(raw.state(-6, 0, -3), 0); assert.equal(raw.state(90, 0, 0), -1);
  assert.equal(raw.cost(-5, -1, 0), 60); assert.equal(raw.cost(-6, -1, 0), 0);
  assert.doesNotMatch(JSON.stringify({ ...raw, names: 0, costs: 0 }), /opener|127\.0/);
  clock += 3600000; assert.equal(await go(), null, "the same chest again");
  for (let i = 1; i <= 14; i++) { clock += 61000; assert.ok(await go({ x: 12, y: 66, z: 3 + i % 15 - 20 })); }
  assert.equal(fs.readdirSync(dir).length, 12);
});
