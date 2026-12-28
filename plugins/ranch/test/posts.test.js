// Walks a bot with the real pathfinder and the real player physics (prismarine-physics).
const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { Vec3 } = require("vec3");
const registry = require("prismarine-registry")("26.1");
const Block = require("prismarine-block")(registry);
const { Physics, PlayerState } = require("prismarine-physics");
const { pathfinder, Movements, goals } = require("mineflayer-pathfinder");
const posts = require("../src/posts");

// A pit: ground at y 65 around it, floor 2 lower (feet at 64), x and z 0-6. post: the corner block.
function pit({ corner = [0, 0], post = "oak_fence", carpet = "white_carpet", start = [3.5, 64, 3.5] } = {}) {
  const state = (n, p) => p ? Block.fromProperties(registry.blocksByName[n].id, p, 0).stateId : registry.blocksByName[n].defaultState;
  // The post joins the pit's two walls, as it does in the game.
  const arms = { north: corner[1] === 0, south: corner[1] === 6, west: corner[0] === 0, east: corner[0] === 6 };
  const S = { air: state("air"), stone: state("stone"), post: state(post, post === "oak_fence" ? { ...arms, waterlogged: false } : null), carpet: state(carpet) };
  const at = p => {
    const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z), inPit = x >= 0 && x <= 6 && z >= 0 && z <= 6;
    let s = y < 64 || (y < 66 && !inPit) ? S.stone : S.air;
    if (x === corner[0] && z === corner[1]) { if (y === 64) s = S.post; if (y === 65) s = S.carpet; }
    const b = Block.fromStateId(s, 0); b.position = new Vec3(x, y, z); return b;
  };
  const bot = new EventEmitter(); bot.setMaxListeners(50);
  Object.assign(bot, { registry, version: "26.1", entities: {}, game: { minY: -64, gameMode: "survival" }, jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0, inventory: { items: () => [], slots: [] },
    controlState: { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false },
    entity: { position: new Vec3(...start), velocity: new Vec3(0, 0, 0), onGround: true, yaw: 0, pitch: 0, effects: {}, attributes: {}, eyeHeight: 1.62, height: 1.8, width: 0.6 },
    blockAt: at, supportFeature: f => registry.supportFeature(f), stopDigging() {} });
  bot.setControlState = (k, v) => { bot.controlState[k] = v; };
  bot.getControlState = k => bot.controlState[k];
  bot.clearControlStates = () => { for (const k in bot.controlState) bot.controlState[k] = false; };
  bot.look = async (yaw, pitch) => { bot.entity.yaw = yaw; bot.entity.pitch = pitch; };
  bot.lookAt = async p => { const d = p.minus(bot.entity.position); bot.entity.yaw = Math.atan2(-d.x, -d.z); };
  const world = { getBlock: at };
  bot.physics = Physics(registry, world);
  pathfinder(bot);
  const timer = setInterval(() => { for (let i = 0; i < 4; i++) { bot.emit("physicsTick"); const s = new PlayerState(bot, bot.controlState); bot.physics.simulatePlayer(s, world); s.apply(bot); } }, 2);
  return { bot, end: () => clearInterval(timer) };
}
const walking = bot => { const m = new Movements(bot); m.canDig = false; m.allow1by1towers = false; m.allowParkour = false; m.scafoldingBlocks = []; return m; };
const go = (bot, goal, ms = 8000) => { let t; return Promise.race([bot.pathfinder.goto(goal), new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`stuck at ${bot.entity.position}`)), ms); })]).finally(() => clearTimeout(t)); };

test("without the rule there's no way out of the pit", async () => {
  const { bot, end } = pit();
  bot.pathfinder.setMovements(walking(bot));
  await assert.rejects(go(bot, new goals.GoalNear(-5, 66, 3, 1)), /No path|stuck|too long/i);
  end();
});
for (const corner of [[0, 0], [6, 0], [0, 6], [6, 6]]) for (const post of ["oak_fence", "cobblestone_wall"]) {
  test(`climbs out over a carpeted ${post} in corner ${corner} and drops back in`, async () => {
    const { bot, end } = pit({ corner, post });
    try {
      posts.attach(bot);
      bot.pathfinder.setMovements(walking(bot));
      for (let i = 0; i < 2; i++) {
        await go(bot, new goals.GoalNear(corner[0] ? 11 : -5, 66, 3, 1));
        assert.ok(bot.entity.position.y >= 66, `out at ${bot.entity.position}`);
        await go(bot, new goals.GoalNear(3, 64, 3, 1));
        assert.ok(Math.abs(bot.entity.position.y - 64) < 0.01, `back in at ${bot.entity.position}`);
      }
    } finally { end(); }
  });
}
test("a post without a carpet, and an ordinary fence, still can't be climbed", async () => {
  const { bot, end } = pit({ carpet: "air" });
  posts.attach(bot);
  bot.pathfinder.setMovements(walking(bot));
  await assert.rejects(go(bot, new goals.GoalNear(-5, 66, 3, 1)), /No path|stuck|too long/i);
  end();
});

// 1.0.1: only near a pen.
test("1.0.1: far from every pen the rules keep their own getBlock, and get the rule back near one", async () => {
  const { bot, end } = pit();
  try {
    let near = false;
    posts.attach(bot, () => near);
    const m = walking(bot), plain = m.getBlock;
    bot.pathfinder.setMovements(m);
    assert.strictEqual(m.getBlock, plain, "no rule far away");
    await assert.rejects(go(bot, new goals.GoalNear(-5, 66, 3, 1)), /No path|stuck|too long/i);
    near = true; bot.pathfinder.setMovements(m);
    assert.notStrictEqual(m.getBlock, plain, "the rule near a pen");
    await go(bot, new goals.GoalNear(-5, 66, 3, 1));
    assert.ok(bot.entity.position.y >= 66, `out at ${bot.entity.position}`);
    near = false; bot.pathfinder.setMovements(m);
    assert.strictEqual(m.getBlock, plain, "and gone again: the same rules object, its own getBlock back");
    assert.equal(Object.prototype.hasOwnProperty.call(m, "getBlock"), false);
  } finally { end(); }
});
test("1.0.1: nearPen measures across from each pen's middle; a pen without corners doesn't count", () => {
  const pens = [{ corner1: { x: 1000, y: 64, z: 2000 }, corner2: { x: 1010, y: 64, z: 2010 } }, { corner1: null, corner2: null }];
  assert.equal(posts.nearPen(pens, { x: 1005 + 160, y: 70, z: 2005 }), true);
  assert.equal(posts.nearPen(pens, { x: 1005 + 161, y: 70, z: 2005 }), false);
  assert.equal(posts.nearPen(pens, { x: 1005, y: -50, z: 2005 - 160 }), true);
  assert.equal(posts.nearPen([], { x: 0, y: 0, z: 0 }), false);
  assert.equal(posts.nearPen(pens, null), true, "no position yet: keep the rule");
});
test("1.0.2: a copy of the rules (made the way the core copies them for its walk-back check) reads blocks through itself", async () => {
  const seen = [];
  class M { getBlock(pos) { seen.push(this); return { type: 0, position: pos }; } }
  const m = new M(); m.fences = new Set([1]); m.carpets = new Set([2]);
  posts.allowPosts(m);
  const copy = Object.assign(Object.create(Object.getPrototypeOf(m)), m);
  copy.getBlock({ x: 0, y: 0, z: 0 }, 0, 0, 0);
  assert.strictEqual(seen[0], copy, "the copy itself, so its route cache applies");
  m.getBlock({ x: 0, y: 0, z: 0 }, 0, 0, 0);
  assert.strictEqual(seen[1], m);
  const loose = m.getBlock; loose({ x: 0, y: 0, z: 0 }, 0, 0, 0);
  assert.strictEqual(seen[2], m, "called on nothing: the rules it was made for");
  // And the real thing: a copied rules object still finds the way out of the pit over the post.
  const { bot, end } = pit();
  try {
    posts.attach(bot, () => true);
    const w = walking(bot); bot.pathfinder.setMovements(w);
    const c = Object.assign(Object.create(Object.getPrototypeOf(w)), w); c.infiniteLiquidDropdownDistance = false;
    bot.pathfinder.setMovements(c);
    await go(bot, new goals.GoalNear(-5, 66, 3, 1));
    assert.ok(bot.entity.position.y >= 66, `out at ${bot.entity.position}`);
  } finally { end(); }
});

test("1.0.1: someone else's getBlock on top is left alone", () => {
  const m = { fences: new Set([1]), carpets: new Set([2]), getBlock: () => ({ type: 0 }) };
  posts.allowPosts(m); const ours = m.getBlock;
  const theirs = (...a) => ours(...a); m.getBlock = theirs;
  posts.withoutPosts(m); assert.strictEqual(m.getBlock, theirs);
  posts.allowPosts(m); assert.strictEqual(m.getBlock, theirs);
});
