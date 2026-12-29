// core/src/shared/open.js: chest spots that need no keep-out zones. A bot that knows where it
// belongs (bot.torikHome here) uses the spot a bot coming from home would use, walks down to it even
// with the chest in sight from above, and skips spots it couldn't walk home from. Made-up world: the
// chest stands on a platform (z <= 0, floor at 64); next to it a lower floor (z >= 1, floor at 61);
// home is out on the lower floor. Nothing in it uses zones.
const test = require("node:test");
const assert = require("node:assert");
const { Vec3 } = require("vec3");
const speed = require("../src/bot/speed");
const { openChest, wayBack, _forget } = require("../src/shared/open");

const CHEST = new Vec3(0, 64, 0), HOME = { x: 0, y: 61, z: 12 };
const top = (x, z, flat) => flat || z <= 0 ? 63 : 60;   // the highest solid block of a column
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
const high = p => p.y >= 63.5;   // standing on the platform
// way(from, to): can a bot walk from one place to another? Default: anywhere, down from the platform too,
// but never up onto it from the lower floor.
const downOnly = (from, to) => high(from) || !high(to);
function fakeBot({ at, home = HOME, flat = false, way = downOnly, composite = true }) {
  const chest = { name: "chest", position: CHEST, getProperties: () => ({ type: "single", facing: "north" }), shapes: [[.0625, 0, .0625, .9375, .875, .9375]] };
  const air = p => ({ name: "air", position: p, shapes: [], boundingBox: "empty" });
  const stone = p => ({ name: "stone", position: p, shapes: [[0, 0, 0, 1, 1, 1]], boundingBox: "block" });
  const searches = [];
  const bot = { entity: { position: at, eyeHeight: 1.62, velocity: new Vec3(0, 0, 0) }, clicked: null, walks: [], searches,
    torikHome: () => home,
    blockAt: p => (p.x === CHEST.x && p.y === CHEST.y && p.z === CHEST.z ? chest : p.y <= top(p.x, p.z, flat) ? stone(p) : air(p)),
    world: { raycast },
    lookAt: async () => {}, clearControlStates() {},
    pathfinder: { setGoal() {}, movements: { exclusionAreasStep: [] },
      getPathFromTo: function* (mv, start, goal) {
        searches.push({ start, goal });
        const targets = goal.goals || [goal];
        const ok = targets.filter(t => way(start, new Vec3(t.x + .5, t.y, t.z + .5)));
        if (!ok.length) { yield { result: { status: "noPath", path: [] } }; return; }
        ok.sort((a, b) => start.distanceTo(new Vec3(a.x, a.y, a.z)) - start.distanceTo(new Vec3(b.x, b.y, b.z)));
        yield { result: { status: "success", path: [{ x: ok[0].x + .5, y: ok[0].y, z: ok[0].z + .5 }] } };
      } },
    openContainer: async (block, direction, cursor) => { bot.clicked = { block, direction, cursor }; return { title: "x" }; } };
  bot.goals = { GoalNear: class { constructor(x, y, z, r) { Object.assign(this, { x, y, z, r }); } }, GoalGetToBlock: class {} };
  if (composite) bot.goals.GoalCompositeAny = class { constructor(goals) { this.goals = goals; } };
  return bot;
}
const walker = bot => async g => { bot.walks.push(g); bot.entity.position = new Vec3(g.x + .5, g.y, g.z + .5); };
const open = (bot, says = []) => openChest(bot, CHEST, { goals: bot.goals, walk: walker(bot), say: t => says.push(t) });

test("on the platform with the chest in sight: walks down to the spot it uses coming from home", async () => {
  speed.useMode?.("exact"); _forget();
  const bot = fakeBot({ at: new Vec3(1.5, 64, .5) }), says = [];
  assert.ok(await open(bot, says));
  assert.equal(bot.walks.length, 1, says.join("\n"));
  assert.equal(bot.walks[0].y, 61, "the lower floor, where a bot from home stands");
  assert.ok(bot.clicked, "the chest was opened");
  assert.ok(says.some(t => /standing above the spot it opens the .* from when it comes from home; walking there first/.test(t)), says.join("\n"));
});

test("on the platform, the chest out of reach: the spot used from home goes first, not the nearest one", async () => {
  speed.useMode?.("exact"); _forget();
  const bot = fakeBot({ at: new Vec3(-6.5, 64, -3.5) }), says = [];
  assert.ok(await open(bot, says));
  assert.equal(bot.walks[0].y, 61, says.join("\n"));
  assert.ok(bot.clicked);
});

test("on the lower floor with the chest in sight: opens from where it stands (unchanged)", async () => {
  speed.useMode?.("exact"); _forget();
  const bot = fakeBot({ at: new Vec3(.5, 61, 1.5) });
  assert.ok(await open(bot));
  assert.equal(bot.walks.length, 0);
  assert.ok(bot.clicked);
});

test("the spot used from home is worked out once per chest and kept", async () => {
  speed.useMode?.("exact"); _forget();
  const a = fakeBot({ at: new Vec3(1.5, 64, .5) });
  await open(a);
  const fromHome = bot => bot.searches.filter(s => s.goal.goals && s.start.z > 10).length;   // reachableFirst searches from the bot
  const first = fromHome(a);
  assert.equal(first, 1, "one search from home to all the spots");
  const b = fakeBot({ at: new Vec3(-1.5, 64, -.5) });
  await open(b);
  assert.equal(fromHome(b), 0, "a second bot with the same home asks no more");
  assert.equal(b.walks[0].y, 61);
});

test("a spot it couldn't walk home from is skipped for one that leads home", async () => {
  speed.useMode?.("exact"); _forget();
  // Flat world, no way to work out the spot from home (no GoalCompositeAny): the nearest spot is
  // a dead end, the others lead home.
  const trap = p => Math.floor(p.x) === 4 && Math.floor(p.z) === 0;
  const bot = fakeBot({ at: new Vec3(7.5, 64, .5), flat: true, composite: false, way: (from, to) => !trap(from) }), says = [];
  assert.ok(await open(bot, says));
  assert.ok(bot.walks.length >= 1);
  assert.ok(!(bot.walks[0].x === 4 && bot.walks[0].z === 0), `not the dead end (${bot.walks[0].x}, ${bot.walks[0].z})`);
  assert.ok(says.some(t => /no way to walk home from it/.test(t)), says.join("\n"));
  assert.ok(bot.clicked);
});

test("no spot leads home: as before, a spot it can walk back to where it stands from", async () => {
  speed.useMode?.("exact"); _forget();
  const homeAt = new Vec3(HOME.x + .5, HOME.y, HOME.z + .5);
  const bot = fakeBot({ at: new Vec3(7.5, 64, .5), flat: true, composite: false, way: (from, to) => to.distanceTo(homeAt) > 4 }), says = [];
  assert.ok(await open(bot, says));
  assert.equal(bot.walks.length, 1, says.join("\n"));
  assert.ok(bot.clicked);
});

test("without a home, or with one far away, nothing changes", async () => {
  speed.useMode?.("exact"); _forget();
  for (const home of [null, { x: 5000, y: 61, z: 0 }]) {
    const bot = fakeBot({ at: new Vec3(1.5, 64, .5), home });
    await open(bot);
    assert.equal(bot.walks.length, 0, `home ${JSON.stringify(home)}: opens from where it stands, as before`);
    assert.equal(bot.searches.filter(s => s.goal.goals && s.start.z > 10).length, 0);
  }
});

test("wayBack() with a home: the way has to lead there, not back to where the bot stands", async () => {
  const bot = fakeBot({ at: new Vec3(.5, 64, -2.5) });
  const roofSpot = new Vec3(1, 64, 0), floorSpot = new Vec3(1, 61, 1), home = new Vec3(HOME.x, HOME.y, HOME.z);
  assert.equal(await wayBack(bot, floorSpot, bot.goals), false, "old rule: no way back up to where it stands");
  assert.equal(await wayBack(bot, floorSpot, bot.goals, home), true, "but it leads home");
  assert.equal(await wayBack(bot, roofSpot, bot.goals, home), true, "down from the platform to home");
  const low = fakeBot({ at: new Vec3(.5, 61, 4.5), way: (from, to) => !(high(from) && !high(to)) && downOnly(from, to) });
  assert.equal(await wayBack(low, roofSpot, low.goals, home), false, "a spot with no way home");
});
