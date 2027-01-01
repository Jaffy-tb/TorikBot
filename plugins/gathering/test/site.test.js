// The box itself: what is accepted, how bots share it, where the stairs are.
const test = require("node:test");
const assert = require("node:assert/strict");
const Database = require("better-sqlite3");
const { Vec3 } = require("vec3");
const { createBoxes, distanceTo } = require("../src/boxes");
const { createSite, CLAIM_MS } = require("../src/site");

const box = (x, y, z, more) => ({ id: 1, min: { x: 0, y: 0, z: 0 }, max: { x: x - 1, y: y - 1, z: z - 1 }, ...more });
function kept(t) { const db = new Database(":memory:"); db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)"); t.after(() => db.close()); return createBoxes(db); }

test("a box is saved with its corners in order, and refused with a reason", t => {
  const boxes = kept(t), b = boxes.put({ name: " Pit ", corner1: "10 60 -5", corner2: "3 20 7", bots: ["2", 2, 3], command: "/home pit" });
  assert.deepEqual([b.name, b.min, b.max, b.bots, b.takeStairs, b.atBase], ["Pit", { x: 3, y: 20, z: -5 }, { x: 10, y: 60, z: 7 }, [2, 3], true, false]);
  for (const [bad, why] of [[{ corner1: "1 2" }, /corner/i], [{ corner1: "0 0 0", corner2: "300 5 5" }, /256/], [{ corner1: "0 0 0", corner2: "200 100 200" }, /1,000,000/], [{ corner1: "0 0 0", corner2: "0 20 9" }, /2 blocks wide/],
    [{ corner1: "0 -70 0", corner2: "3 0 3" }, /-64 and 319/], [{ corner1: "0 0 0", corner2: "3 3 3", command: "/tp 100 64 200" }, /coordinates/], [{ corner1: "0 0 0", corner2: "3 3 3", command: "home" }, /start with/]]) assert.throws(() => boxes.put(bad), why);
  assert.throws(() => boxes.put({ id: 9, corner1: "0 0 0", corner2: "1 1 1" }), /gone/);
});

test("the yes to digging at the base doesn't move along with the box", t => {
  const boxes = kept(t), b = boxes.put({ corner1: "0 0 0", corner2: "3 3 3", atBase: true });
  assert.equal(boxes.put({ id: b.id, name: "Same place" }).atBase, true); assert.equal(boxes.put({ id: b.id, corner2: "9 3 3" }).atBase, false);
});

test("how far a place is from a box", () => { const b = box(4, 4, 4); assert.equal(distanceTo(b, { x: 2, y: 1, z: 3 }), 0); assert.equal(distanceTo(b, { x: 7, y: 1, z: 0 }), 4); });

test("patches cover the box once, and there are enough for all bots", () => {
  for (const [x, z, bots] of [[16, 16, 1], [10, 7, 6], [3, 3, 9], [1, 30, 2], [40, 40, 9]]) {
    const s = createSite(box(x, 4, z), { bots }); let n = 0;
    for (const q of s.patches) n += (q.x1 - q.x0 + 1) * (q.z1 - q.z0 + 1);
    assert.equal(n, x * z); if (x * z >= bots * 8) assert.ok(s.patches.length >= bots, `${x}x${z}: ${s.patches.length} for ${bots}`);
    for (let i = 0; i < x; i++) for (let j = 0; j < z; j++) assert.ok(s.patchAt(new Vec3(i, 0, j)));
  }
});

test("a patch waits for the higher ones beside it, and belongs to one bot until that bot is gone", () => {
  let now = 0; const told = [], s = createSite(box(10, 6, 5), { bots: 1, now: () => now, tell: m => told.push(m) }), [a, b] = s.patches;
  assert.equal(s.patches.length, 2); a.layer--; assert.equal(s.workable(a), false); assert.equal(s.workable(b), true); b.layer--; assert.equal(s.workable(a), true);
  s.claim(a, 1); assert.equal(s.holder(a), 1); s.claim(b, 1); assert.equal(s.holder(a), null); assert.equal(told.length, 2);
  s.heard({ box: 1, patch: 0, of: 2, bot: 7 }); assert.equal(s.holder(a), 7); s.heard({ box: 1, patch: 1, of: 2, bot: 7 }); assert.equal(s.holder(b), 1, "the lower number keeps it");
  now += CLAIM_MS + 1; assert.equal(s.holder(b), null);
});

test("the stairs go down one block for each block along the wall", () => {
  const s = createSite(box(4, 10, 5)); s.decideStairs({ from: 3 }); const steps = [];
  for (let y = 9; y >= 0; y--) for (let x = 0; x < 4; x++) for (let z = 0; z < 5; z++) if (s.isStep(new Vec3(x, y, z))) steps.push(new Vec3(x, y, z));
  assert.equal(steps.length, 9);
  for (let i = 1; i < steps.length; i++) { const d = steps[i].minus(steps[i - 1]); assert.equal(d.y, -1); assert.equal(Math.abs(d.x) + Math.abs(d.z), 1); }
});

test("what is left at the end is tried again, and stays once that changes nothing", async () => {
  const s = createSite(box(4, 4, 4)), look = { inTurn: fn => fn(), isAir: p => !(p.x === 1 && p.y === 2 && p.z === 1), judge: () => ({ act: "dig" }) };
  for (const q of s.patches) q.layer = -1;
  assert.equal(await s.sweep(look), "again"); assert.equal(s.dugDown(), false); for (const q of s.patches) q.layer = -1;
  assert.equal(await s.sweep(look), "again"); for (const q of s.patches) q.layer = -1; assert.equal(await s.sweep(look), "stuck");
  let clean = createSite(box(4, 4, 4)); assert.equal(await clean.sweep({ ...look, isAir: () => true }), "clear");
  clean = createSite(box(4, 4, 4)); assert.equal(await clean.sweep({ ...look, judge: () => ({ act: "stay", why: "kept", name: "chest" }) }), "clear"); clean.finish(); assert.deepEqual(clean.report(), { percent: 100, phase: "done", stays: { "kept:chest": 1 } });
});
