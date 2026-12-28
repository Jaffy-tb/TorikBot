// core/src/shared/open.js: a chest within reach opens even when no clear ray reaches it
// (the owner, trading: bot next to the supply chests, "couldn't find a place to stand").
const test = require("node:test");
const assert = require("node:assert");
const { Vec3 } = require("vec3");
const speed = require("../src/bot/speed");
const { openChest } = require("../src/shared/open");

function fakeBot({ at, chest, raycast }) {
  const blocks = { [chest.toString()]: { name: "chest", position: chest, getProperties: () => ({ type: "single", facing: "north" }), shapes: [[.0625, 0, .0625, .9375, .875, .9375]] } };
  const air = p => ({ name: "air", position: p, shapes: [], boundingBox: "empty" });
  const stone = p => ({ name: "stone", position: p, shapes: [[0, 0, 0, 1, 1, 1]], boundingBox: "block" });
  const bot = { entity: { position: at, eyeHeight: 1.62, velocity: new Vec3(0, 0, 0) }, clicked: null, walks: 0,
    blockAt: p => blocks[p.toString()] || (p.y < chest.y ? stone(p) : air(p)),
    world: { raycast },
    lookAt: async () => {}, clearControlStates() {}, pathfinder: { setGoal() {} },
    openContainer: async (block, direction, cursor) => { bot.clicked = { block, direction, cursor }; return { title: "x" }; } };
  return bot;
}

test("opens a chest within reach when something blocks every ray", async () => {
  speed.useMode?.("exact");
  const chest = new Vec3(3000000, 64, 5000000);
  // Every ray hits a glass pane first (in front of the chest).
  const raycast = () => ({ name: "glass_pane", position: chest.offset(1, 0, 0), face: 5, intersect: chest.offset(1.5, .5, .5) });
  const bot = fakeBot({ at: new Vec3(chest.x + 2.5, 64, chest.z + .5), chest, raycast });
  const says = [];
  const w = await openChest(bot, chest, { say: t => says.push(t), goals: {}, walk: async () => { bot.walks++; } });
  assert.ok(w);
  assert.deepEqual([bot.clicked.direction.x, bot.clicked.direction.y, bot.clicked.direction.z], [1, 0, 0], "clicks the face toward the bot");
  assert.equal(bot.walks, 0, "no walking when it's already within reach");
  assert.ok(says.some(t => /glass_pane .* in the way/.test(t)), says.join("\n"));
});

test("too far and nothing visible: the error says where the bot is and what's in the way", async () => {
  speed.useMode?.("exact");
  const chest = new Vec3(0, 64, 0);
  const raycast = () => ({ name: "oak_planks", position: new Vec3(3, 64, 0), face: 5, intersect: new Vec3(3.5, 65, .5) });
  const bot = fakeBot({ at: new Vec3(10.5, 64, .5), chest, raycast });
  await assert.rejects(openChest(bot, chest, { goals: { GoalGetToBlock: class {}, GoalNear: class {} }, walk: async () => {} }),
    /bot at 10, 64, 0, 10\.\d blocks away; oak_planks at 3, 64, 0 blocks the view/);
});

test("a glass wall: walks up to the glass from 5 blocks out, then clicks the chest through it", async () => {
  speed.useMode?.("exact");
  const chest = new Vec3(3000000, 64, 5000000);
  const glass = chest.offset(1, 0, 0);
  const raycast = () => ({ name: "white_stained_glass", position: glass, face: 5, intersect: glass.offset(1, .5, .5) });
  const bot = fakeBot({ at: new Vec3(3000005.5, 64, 5000000.5), chest, raycast });
  const goals = { GoalNear: class { constructor(x, y, z, r) { Object.assign(this, { x, y, z, r }); } }, GoalGetToBlock: class {} };
  // The open floor in front of the glass is walkable: GoalNear lands the bot r blocks east.
  const walk = async g => { bot.walks++; if (g.r) bot.entity.position = new Vec3(g.x + g.r + .5, 64, g.z + .5); };
  await openChest(bot, chest, { goals, walk, say: () => {} });
  assert.equal(bot.walks, 1);
  assert.equal(bot.clicked.direction.x, 1);
});

test("the pathfinder finds no path: the bot walks straight up to the glass", async () => {
  speed.useMode?.("exact");
  const chest = new Vec3(3000000, 64, 5000000);
  const glass = chest.offset(1, 0, 0);
  const raycast = () => ({ name: "white_stained_glass", position: glass, face: 5, intersect: glass.offset(1, .5, .5) });
  const bot = fakeBot({ at: new Vec3(3000005.5, 64, 5000000.5), chest, raycast });
  const goals = { GoalNear: class { constructor(x, y, z, r) { Object.assign(this, { x, y, z, r }); } }, GoalGetToBlock: class {} };
  // Movement keys move the bot 0.2 blocks per tick toward where it looks; never into the glass.
  let look = null; const keys = {};
  bot.lookAt = async p => { look = p; };
  bot.setControlState = (k, v) => { keys[k] = v; };
  bot.clearControlStates = () => { for (const k in keys) keys[k] = false; };
  const tick = setInterval(() => {
    if (!keys.forward || !look) return;
    const p = bot.entity.position, dx = look.x - p.x, dz = look.z - p.z, d = Math.hypot(dx, dz); if (d < .01) return;
    const nx = p.x + dx / d * Math.min(.2, d), nz = p.z + dz / d * Math.min(.2, d);
    if (nx < glass.x + 1) return;                         // glass wall
    bot.entity.position = new Vec3(nx, p.y, nz);
  }, 20);
  try {
    await openChest(bot, chest, { goals, walk: async () => { bot.walks++; }, say: () => {} });   // pathfinder: "done", never moved
    assert.equal(bot.clicked.direction.x, 1);
    assert.ok(bot.entity.position.x < chest.x + 4, `walked closer (x ${bot.entity.position.x})`);
  } finally { clearInterval(tick); }
});

test("the straight walk stops at a hole instead of stepping in (a bot fell into a hole)", async () => {
  speed.useMode?.("exact");
  const { straightWalk, edgeAhead } = require("../src/shared/open");
  const chest = new Vec3(0, 80, 10);
  const bot = fakeBot({ at: new Vec3(.5, 80, .5), chest, raycast: () => null });
  // A 2x2 hole, 5 deep, at x 0-1, z 3-4.
  const real = bot.blockAt;
  bot.blockAt = p => (p.x >= 0 && p.x <= 1 && p.z >= 3 && p.z <= 4 && p.y < 80 && p.y >= 75) ? { name: "air", position: p, shapes: [], boundingBox: "empty" } : real(p);
  let look = null; const keys = {};
  bot.lookAt = async p => { look = p; };
  bot.setControlState = (k, v) => { keys[k] = v; };
  bot.clearControlStates = () => { for (const k in keys) keys[k] = false; };
  const tick = setInterval(() => {
    if (!keys.forward || !look) return;
    const p = bot.entity.position, dx = look.x - p.x, dz = look.z - p.z, d = Math.hypot(dx, dz); if (d < .01) return;
    bot.entity.position = new Vec3(p.x + dx / d * Math.min(.2, d), p.y, p.z + dz / d * Math.min(.2, d));
  }, 20);
  try {
    const r = await straightWalk(bot, { x: .5, y: 80, z: 7.5 }, 4000);
    assert.equal(r.arrived, false);
    assert.match(r.stopped, /drop ahead/);
    assert.ok(bot.entity.position.z < 3, `stopped before the hole (z ${bot.entity.position.z.toFixed(2)})`);
  } finally { clearInterval(tick); }
  // A one-block step down is fine; lava is not.
  bot.entity.position = new Vec3(.5, 80, .5);
  bot.blockAt = p => (p.x === 0 && p.z === 1 && p.y === 79) ? { name: "air", position: p, shapes: [], boundingBox: "empty" } : real(p);
  assert.equal(edgeAhead(bot, { x: .5, z: 5 }), null);
  bot.blockAt = p => (p.x === 0 && p.z === 1 && p.y === 79) ? { name: "lava", position: p, shapes: [], boundingBox: "empty" } : real(p);
  assert.match(edgeAhead(bot, { x: .5, z: 5 }), /lava/);
});

// rc.104: a standing spot it couldn't walk back from is skipped (a bot on a ledge).
function backRig(statusFrom) {
  const chest = new Vec3(0, 64, 0);
  const raycast = () => ({ name: "chest", position: chest, face: 1, intersect: chest.offset(.5, .875, .5) });   // the top, from anywhere in reach
  const bot = fakeBot({ at: new Vec3(10.5, 64, .5), chest, raycast });
  const goals = { GoalNear: class { constructor(x, y, z, r) { Object.assign(this, { x, y, z, r }); } }, GoalGetToBlock: class { constructor(x, y, z) { Object.assign(this, { x, y, z, r: "block" }); } } };
  const checked = [], walks = [], says = [];
  bot.pathfinder.movements = { maxDropDown: 4, infiniteLiquidDropdownDistance: true };
  bot.pathfinder.getPathFromTo = function* (mv, from, goal) {
    checked.push({ from: [from.x, from.y, from.z], water: mv.infiniteLiquidDropdownDistance, to: [goal.x, goal.y, goal.z, goal.r] });
    yield { result: { status: "partial", path: [] } };
    yield { result: { status: statusFrom(from), path: [] } };
  };
  const walk = async g => { walks.push([g.x, g.y, g.z, g.r]); if (g.r === 0) bot.entity.position = new Vec3(g.x + .5, g.y, g.z + .5); };
  return { chest, bot, goals, checked, walks, says, walk };
}
test("rc.104: a standing spot it couldn't walk back from is skipped; the next one is used", async () => {
  speed.useMode?.("exact");
  const r = backRig(from => from.x === 4.5 && from.z === .5 ? "noPath" : "success");
  await openChest(r.bot, r.chest, { goals: r.goals, walk: r.walk, say: t => r.says.push(t) });
  assert.ok(r.bot.clicked, "opened");
  assert.ok(!r.walks.some(w => w.join() === "4,64,0,0"), `never walked to the spot with no way back: ${JSON.stringify(r.walks)}`);
  assert.equal(r.walks.length, 1); assert.equal(r.walks[0][0], 4); assert.equal(r.walks[0][3], 0);
  assert.equal(r.checked[0].water, false, "the way back may not count on a long drop into water");
  assert.deepEqual(r.checked[0].to, [10, 64, 0, 2], "back to where the bot stood");
  assert.equal(r.bot.pathfinder.movements.infiniteLiquidDropdownDistance, true, "the bot's own route rules are left as they were");
  assert.ok(r.says.some(t => /not using the spot at 4, 64, 0 .*no way to walk back/.test(t)), r.says.join("\n"));
});
test("rc.104: when every spot that sees the chest has no way back, it doesn't walk at all and says so", async () => {
  speed.useMode?.("exact");
  const r = backRig(() => "noPath");
  await assert.rejects(openChest(r.bot, r.chest, { goals: r.goals, walk: r.walk, say: () => {} }), /4 spots that could see it had no way to walk back/);
  assert.deepEqual(r.walks, [], "no walk, not even \"near\" the chest");
});
test("rc.104: a way-back search that runs out of time counts as a way back (as before)", async () => {
  speed.useMode?.("exact");
  const r = backRig(() => "timeout");
  await openChest(r.bot, r.chest, { goals: r.goals, walk: r.walk, say: () => {} });
  assert.ok(r.bot.clicked); assert.deepEqual(r.walks[0], [4, 64, 0, 0], "the nearest spot, as before");
});

// rc.104: far from the chest, a spot the bot can get to goes first.
function pickRig({ reach, back = () => "success", at = new Vec3(10.5, 64, .5), prefer = () => 0 }) {
  const r = backRig(() => "success");
  r.bot.entity.position = at;
  r.goals.GoalCompositeAny = class { constructor(goals) { this.goals = goals; } };
  const plans = [];
  r.bot.pathfinder.getPathFromTo = function* (mv, from, goal) {
    if (goal.goals) {
      const ok = goal.goals.filter(g => reach(g)).sort((a, b) => prefer(a) - prefer(b)); plans.push(goal.goals.length);
      yield { result: { status: "partial", path: [] } };
      yield ok.length ? { result: { status: "success", path: [{ x: 9, y: 64, z: 0 }, { x: ok[0].x, y: ok[0].y, z: ok[0].z }] } } : { result: { status: "noPath", path: [] } };
      return;
    }
    r.checked.push({ from: [from.x, from.y, from.z] });
    yield { result: { status: back(from), path: [] } };
  };
  return { ...r, plans };
}
test("rc.104: far from the chest, the spot the bot can get to goes first (not the nearest ones)", async () => {
  speed.useMode?.("exact");
  const r = pickRig({ reach: g => g.x === -4 && g.z === 0 });
  await openChest(r.bot, r.chest, { goals: r.goals, walk: r.walk, say: t => r.says.push(t) });
  assert.ok(r.bot.clicked, "opened");
  assert.deepEqual(r.walks[0], [-4, 64, 0, 0], `walked to the reachable spot first: ${JSON.stringify(r.walks)}`);
  assert.equal(r.plans.length, 1, "one planning search");
  assert.ok(r.says.some(t => /walking to the spot at -4, 64, 0 first/.test(t)), r.says.join("\n"));
});
test("rc.104: a reachable spot with no way back is left out and the next reachable one is used", async () => {
  speed.useMode?.("exact");
  const r = pickRig({ reach: g => (g.x === -4 && g.z === 0) || (g.x === 0 && g.z === -4), prefer: g => (g.x === -4 ? 0 : 1), back: from => from.x === -3.5 && from.z === .5 ? "noPath" : "success" });
  await openChest(r.bot, r.chest, { goals: r.goals, walk: r.walk, say: () => {} });
  assert.ok(r.bot.clicked);
  assert.deepEqual(r.walks[0], [0, 64, -4, 0], `the trapped spot was skipped: ${JSON.stringify(r.walks)}`);
  assert.ok(!r.walks.some(w => w.join() === "-4,64,0,0"));
  assert.equal(r.plans.length, 2, "planned again without it");
});
test("rc.104: no spot reachable, or close to the chest already: the nearest spots, as before", async () => {
  speed.useMode?.("exact");
  const none = pickRig({ reach: () => false });
  await openChest(none.bot, none.chest, { goals: none.goals, walk: none.walk, say: () => {} });
  assert.deepEqual(none.walks[0], [4, 64, 0, 0], "nearest first when nothing is reachable");
  const near = pickRig({ reach: g => g.x === -4, at: new Vec3(5.5, 64, .5) });
  await openChest(near.bot, near.chest, { goals: near.goals, walk: near.walk, say: () => {} });
  assert.equal(near.plans.length, 0, "no planning search within 6 blocks");
  assert.deepEqual(near.walks[0], [4, 64, 0, 0]);
});

