// rc.130: a bot with nothing to do never looks an enderman in the eye (core/src/bot/enderman-eyes.js).
const { test } = require("node:test"), assert = require("node:assert/strict"), { EventEmitter } = require("node:events"), { Vec3 } = require("vec3");
const { install, lookAway, DOWN } = require("../src/bot/enderman-eyes");
const mob = (name, x) => ({ name, position: new Vec3(x, 64, 0) });
function fake(over = {}) {
  const bot = Object.assign(new EventEmitter(), { entity: { yaw: 1, pitch: 0, position: new Vec3(0, 64, 0) }, entities: { 5: mob("enderman", 30) }, pathfinder: { goal: null, isMoving: () => false }, controlState: { forward: false }, looked: [] }, over);
  bot.look = async (yaw, pitch) => { bot.looked.push([yaw, pitch]); bot.entity.pitch = pitch; }; return bot;
}
test("an idle bot looks at its feet once and keeps its direction", async () => {
  const bot = fake(); assert.equal(await lookAway(bot, 1, {}), true); assert.deepEqual(bot.looked, [[1, DOWN]]); assert.equal(await lookAway(bot, 1, {}), false);
});
test("no enderman within 64 blocks: it looks where it likes", async () => {
  for (const entities of [{}, { 5: mob("cow", 3) }, { 5: mob("enderman", 65) }, { 5: { name: "enderman" } }]) assert.equal(await lookAway(fake({ entities }), 1, {}), false);
});
test("a bot that is doing something is left alone", async () => {
  for (const over of [{ pathfinder: { goal: {} } }, { pathfinder: { goal: null, isMoving: () => true } }, { targetDigBlock: {} }, { currentWindow: {} }, { usingHeldItem: true }, { torikHold: { why: "x" } }, { controlState: { back: true } }, { entity: null }])
    assert.equal(await lookAway(fake(over), 1, {}), false, Object.keys(over)[0]);
  const jobs = { broken: { has() { throw new Error("x"); } }, gathering: { has: () => false }, fishing: { has: id => id === 1 } };
  assert.equal(await lookAway(fake(), 1, jobs), false); assert.equal(await lookAway(fake(), 2, jobs), true);
});
test("it keeps watch while the bot is on, and stops when it leaves", async () => {
  const bot = fake(), wait = () => new Promise(r => setTimeout(r, 60)); install(bot, 1, { everyMs: 10 });
  await wait(); assert.equal(bot.entity.pitch, DOWN); bot.entity.pitch = 0.4; await wait(); assert.equal(bot.entity.pitch, DOWN);
  bot.emit("end"); bot.entity.pitch = 0.4; await wait(); assert.equal(bot.entity.pitch, 0.4);
});

// rc.143: a real bot against the game's own rule for "looked in the eye" (dot > 1 - 0.025 / distance).
const { createWorld, everydayRules, goals } = require("./support/walk-world"), walking = require("../src/bot/walking"), switches = require("../src/utils/core-switches");
const nap = ms => new Promise(r => setTimeout(r, ms));
async function plain(run, { build = () => {}, start = [0.5, 65, 0.5] } = {}) {
  const w = await createWorld({ size: 5, build: k => { k.fill([-70, 64, -70], [70, 64, 70], "stone"); build(k); } });
  try {
    const bot = await w.join("walker", new Vec3(...start), { prepare: b => { walking.install(b); install(b, 1); } }); bot.pathfinder.setMovements(everydayRules(bot));
    let n = 0; const man = (x, y, z) => { const e = { id: 900 + n++, name: "enderman", type: "hostile", position: new Vec3(x, y, z), height: 2.9, width: 0.6 }; bot.entities[e.id] = e; bot.emit("entitySpawn", e); return e; };
    // What the server believes: the last look that was sent.
    const seen = { now: 0, most: 0, ticks: 0, pitch: 0 }; let look = { yaw: 0, pitch: 0 };
    const write = bot._client.write; bot._client.write = function (name, q) { if (name === "look" || name === "position_look") look = { yaw: q.yaw, pitch: q.pitch }; return write.apply(this, arguments); };
    bot.on("physicsTick", () => {
      const a = look.yaw * Math.PI / 180, b = look.pitch * Math.PI / 180, v = [-Math.sin(a) * Math.cos(b), -Math.sin(b), Math.cos(a) * Math.cos(b)], p = bot.entity.position;
      const hit = Object.values(bot.entities).some(e => { if (e.name !== "enderman") return false; const d = [e.position.x - p.x, e.position.y + 2.55 - p.y - 1.62, e.position.z - p.z], l = Math.hypot(...d); return l < 64 && (d[0] * v[0] + d[1] * v[1] + d[2] * v[2]) / l > 1 - 0.025 / l; });
      seen.pitch = look.pitch; if (hit) { seen.ticks++; seen.most = Math.max(seen.most, ++seen.now); } else seen.now = 0;
    });
    await run({ w, bot, man, seen, p: w.players.get("walker") });
  } finally { switches.on.endermanEyes = true; w.close(); }
}
const ring = man => { for (let i = 0; i < 24; i++) { const a = i * Math.PI / 12, d = 20 + (i * 7) % 40; man(d * Math.cos(a), 65 + (i % 4 ? 0 : i % 8 ? 6 : -9), d * Math.sin(a)); } };
const square = async bot => { for (const [x, z] of [[12, 0], [12, 12], [0, 12], [0, 0]]) await bot.pathfinder.goto(new goals.GoalBlock(x, 65, z)); };
test("a walking bot is looked at by nobody: with the setting off the same walk looks endermen in the eye", async () => plain(async ({ bot, man, seen }) => {
  man(30, 65, 0.5); switches.on.endermanEyes = false; await bot.pathfinder.goto(new goals.GoalBlock(9, 65, 0)); assert.ok(seen.most > 5, `the test shows the fault: ${seen.most}`);
  switches.on.endermanEyes = true; await bot.pathfinder.goto(new goals.GoalBlock(0, 65, 0)); await nap(300); seen.ticks = seen.most = 0;
  ring(man); await nap(200); seen.ticks = seen.most = 0; await square(bot); assert.ok(seen.most <= 1, `looked for ${seen.most} ticks in a row`);
}));
test("after a teleport the look the server gave doesn't stay", async () => plain(async ({ w, bot, p, man, seen }) => {
  man(0.5, 65, 40); await nap(100); w.teleport(p, new Vec3(0.5, 65, 0.5)); await nap(600); assert.ok(seen.most <= 2, `${seen.most} ticks`); assert.ok(seen.pitch > 15);
}));
test("a look at something is kept: digging, throwing, a window; and not for long after that", async () => plain(async ({ bot, man, seen }) => {
  man(30, 65, 0.5); await nap(100); const at = new Vec3(3.5, 66.62, 0.5), up = async () => bot.lookAt(at, true), pitch = () => bot.entity.pitch;
  await up(); const aim = pitch(); assert.ok(Math.abs(aim) < 0.01, `aim ${aim} from ${bot.entity.position} eye ${bot.entity.eyeHeight}`); await nap(120); assert.equal(pitch(), aim);
  for (const k of ["targetDigBlock", "currentWindow", "usingHeldItem"]) { await up(); const was = bot[k]; bot[k] = {}; await nap(700); assert.equal(pitch(), aim, k); bot[k] = was; }
  await nap(700); assert.ok(pitch() < -0.3);
  man(-30, 65, 0.5); bot.look(0, 0.35, true); await nap(900); assert.ok(pitch() > 0.3, "nobody there to look at"); await nap(1200); assert.ok(pitch() < -0.3);
}));
test("without endermen nothing changes", async () => plain(async ({ bot, seen }) => { await bot.pathfinder.goto(new goals.GoalBlock(9, 65, 0)); assert.ok(seen.pitch === 0); }));
test("digging and placing still aim at their block", async () => plain(async ({ w, bot, man, p }) => {
  ring(man); await nap(200); const b = bot.blockAt(new Vec3(3, 65, 0)), looks = []; const write = bot._client.write;
  bot._client.write = function (name, q) { if (name === "look" || name === "position_look") looks.push(q.pitch); if (name === "block_dig") looks.push("dig"); return write.apply(this, arguments); };
  const dug = bot.dig(b, true).catch(() => {}); await nap(400); const aim = -Math.atan2(65.5 - 65 - 1.62, 3) * 180 / Math.PI; assert.ok(Math.abs(looks.filter(l => l !== "dig").pop() - aim) < 4, `${looks} for ${aim}`); assert.ok(looks.includes("dig")); bot.stopDigging(); await dug;
}, { build: k => k.set(3, 65, 0, "stone") }));
