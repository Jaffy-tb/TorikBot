// core/src/shared/open.js: chest spots inside keep-out zones come last, and a bot standing
// inside one walks out to open the chest (before, bots stayed on a roof: the chest was in
// sight from the roof, so they never came down). Made-up world: a stone floor, one chest.
const test = require("node:test");
const assert = require("node:assert");
const { Vec3 } = require("vec3");
const speed = require("../src/bot/speed");
const { openChest, avoided, wayBack } = require("../src/shared/open");

const CHEST = new Vec3(0, 64, 0);
// Ray against the chest's whole block only (nothing else in this world blocks the view).
function raycast(from, dir, max) {
  let tmin = -Infinity, tmax = Infinity, face = -1;
  for (const [a, neg, pos] of [["x", 4, 5], ["y", 0, 1], ["z", 2, 3]]) {
    const lo = CHEST[a], hi = CHEST[a] + 1, o = from[a], d = dir[a];
    if (Math.abs(d) < 1e-9) { if (o < lo || o > hi) return null; continue; }
    let t1 = (lo - o) / d, t2 = (hi - o) / d, f = d > 0 ? neg : pos;
    if (t1 > t2) [t1, t2] = [t2, t1];
    if (t1 > tmin) { tmin = t1; face = f; }
    tmax = Math.min(tmax, t2);
  }
  if (tmin > tmax || tmin < 0 || tmin > max) return null;
  return { name: "chest", position: CHEST, face, intersect: from.plus(dir.scaled(tmin)) };
}
function fakeBot({ at, zone = () => 0, extra = [] }) {
  const chest = { name: "chest", position: CHEST, getProperties: () => ({ type: "single", facing: "north" }), shapes: [[.0625, 0, .0625, .9375, .875, .9375]] };
  const air = p => ({ name: "air", position: p, shapes: [], boundingBox: "empty" });
  const stone = p => ({ name: "stone", position: p, shapes: [[0, 0, 0, 1, 1, 1]], boundingBox: "block" });
  const bot = { entity: { position: at, eyeHeight: 1.62, velocity: new Vec3(0, 0, 0) }, clicked: null, walks: [],
    blockAt: p => (p.x === CHEST.x && p.y === CHEST.y && p.z === CHEST.z ? chest : p.y < CHEST.y ? stone(p) : air(p)),
    world: { raycast },
    lookAt: async () => {}, clearControlStates() {},
    pathfinder: { setGoal() {}, movements: { exclusionAreasStep: [b => (b?.position ? zone(b.position) : 0), ...extra] } },
    openContainer: async (block, direction, cursor) => { bot.clicked = { block, direction, cursor }; return { title: "x" }; } };
  return bot;
}
const goals = { GoalNear: class { constructor(x, y, z, r) { Object.assign(this, { x, y, z, r }); } }, GoalGetToBlock: class {} };
// The walk lands the bot on the goal block.
const walker = bot => async g => { bot.walks.push(g); bot.entity.position = new Vec3(g.x + .5, g.y, g.z + .5); };

test("avoided(): keep-out zones and walk fences count, the small route costs don't", () => {
  const p = new Vec3(3, 64, 3);
  assert.equal(avoided(fakeBot({ at: p, zone: () => 60 }), p), true, "a keep-out zone (60 a step)");
  assert.equal(avoided(fakeBot({ at: p, zone: () => 0, extra: [() => 100] }), p), true, "outside a walk fence (100)");
  assert.equal(avoided(fakeBot({ at: p, zone: () => 30, extra: [() => 30] }), p), true, "two rules together");
  assert.equal(avoided(fakeBot({ at: p, zone: () => 12, extra: [() => 6] }), p), false, "farmland and a mob nearby only make a way dearer");
  assert.equal(avoided(fakeBot({ at: p, zone: () => 0 }), p), false);
  const bare = fakeBot({ at: p }); bare.pathfinder = {};
  assert.equal(avoided(bare, p), false, "no route rules: nothing is avoided");
  assert.equal(avoided(fakeBot({ at: p, zone: () => { throw new Error("broken rule"); } }), p), false, "a broken rule doesn't count");
});

test("standing inside a keep-out zone with the chest in sight: walks out to a spot that sees it first", async () => {
  speed.useMode?.("exact");
  const bot = fakeBot({ at: new Vec3(2.5, 64, .5), zone: p => (p.x >= 1 ? 60 : 0) });
  const says = [];
  const w = await openChest(bot, CHEST, { goals, walk: walker(bot), say: t => says.push(t) });
  assert.ok(w);
  assert.equal(bot.walks.length, 1, says.join("\n"));
  assert.ok(bot.entity.position.x < 1, `ended outside the zone (x ${bot.entity.position.x})`);
  assert.ok(bot.clicked, "the chest was opened");
  assert.ok(says.some(t => /standing inside a keep-out zone; walking to a spot outside it/.test(t)), says.join("\n"));
});

test("standing inside a keep-out zone that covers every spot: opens from where it stands, as before", async () => {
  speed.useMode?.("exact");
  const bot = fakeBot({ at: new Vec3(2.5, 64, .5), zone: () => 60 });
  await openChest(bot, CHEST, { goals, walk: walker(bot), say: () => {} });
  assert.equal(bot.walks.length, 0);
  assert.ok(bot.clicked);
});

test("outside every zone with the chest in sight: no walking (unchanged)", async () => {
  speed.useMode?.("exact");
  const bot = fakeBot({ at: new Vec3(2.5, 64, .5), zone: p => (p.x <= -1 ? 60 : 0) });
  await openChest(bot, CHEST, { goals, walk: walker(bot), say: () => {} });
  assert.equal(bot.walks.length, 0);
  assert.ok(bot.clicked);
});

test("spots inside a keep-out zone come after the others, even when they are nearer", async () => {
  speed.useMode?.("exact");
  // Coming from the west; the zone covers the west side, so the nearest spots are in it.
  const bot = fakeBot({ at: new Vec3(-8.5, 64, .5), zone: p => (p.x <= -1 ? 60 : 0) });
  await openChest(bot, CHEST, { goals, walk: walker(bot), say: () => {} });
  assert.ok(bot.walks.length >= 1);
  assert.ok(bot.walks[0].x >= 0, `first spot outside the zone (x ${bot.walks[0].x})`);
  assert.ok(bot.clicked);
});

test("wayBack(): a bot standing in a keep-out zone doesn't need a way back there", async () => {
  let asked = 0;
  const pf = { getPathFromTo: function* () { asked++; yield { result: { status: "noPath" } }; } };
  const inside = fakeBot({ at: new Vec3(2.5, 64, .5), zone: p => (p.x >= 1 ? 60 : 0) });
  Object.assign(inside.pathfinder, pf);
  assert.equal(await wayBack(inside, new Vec3(-2, 64, 0), goals), true);
  assert.equal(asked, 0, "no search at all");
  const outside = fakeBot({ at: new Vec3(-3.5, 64, .5), zone: p => (p.x >= 1 ? 60 : 0) });
  Object.assign(outside.pathfinder, pf);
  assert.equal(await wayBack(outside, new Vec3(2, 64, 0), goals), false, "outside a zone, a definite no-way still counts");
  assert.equal(asked, 1);
});
