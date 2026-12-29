// core/src/bot/unstick.js: a bot that ended up where it can't walk off sends itself home.
const test = require("node:test");
const assert = require("node:assert");
const { Vec3 } = require("vec3");
const unstick = require("../src/bot/unstick");

const goals = { GoalNear: class { constructor(x, y, z, r) { Object.assign(this, { x, y, z, r }); } } };
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };
function setup({ at = new Vec3(.5, 64, .5), home = { x: 60, y: 64, z: 0 }, wayHome = "noPath", enabled = true, hold = false } = {}) {
  let clock = 1e9;
  const sent = [], logs = [], searches = [];
  const bot = { entity: { position: at }, torikHold: hold ? Promise.resolve() : null,
    pathfinder: { movements: { exclusionAreasStep: [] },
      goto: () => Promise.reject(new Error("No path to the goal!")),
      getPathFromTo: function* (mv, start, goal) { searches.push({ start, goal }); yield { result: { status: typeof wayHome === "function" ? wayHome() : wayHome } }; } } };
  const u = unstick.install(bot, { goals, homeOf: () => home, homeCommand: () => "/home", enabled: () => enabled, now: () => clock,
    teleport: async (b, cmd) => { sent.push(cmd); return true; }, log: (k, t) => logs.push(t) });
  const fail = async (n = 1) => { for (let i = 0; i < n; i++) await bot.pathfinder.goto({}).catch(() => {}); await settle(); };
  return { bot, u, sent, logs, searches, fail, tick: ms => { clock += ms; } };
}

test("three walks with no path from one place and no way home: the home command, once", async () => {
  const s = setup();
  await s.fail(2); assert.deepEqual(s.sent, [], "two aren't enough");
  await s.fail(1); assert.deepEqual(s.sent, ["/home"]);
  assert.ok(s.logs.some(t => /Stuck: 3 walks found no path from here and there's no way to walk home; going home with \/home/.test(t)), s.logs.join("\n"));
  s.tick(5 * 60000); await s.fail(3);
  assert.deepEqual(s.sent, ["/home"], "not again within 30 minutes");
  s.tick(31 * 60000); await s.fail(3);
  assert.deepEqual(s.sent, ["/home", "/home"], "after 30 minutes it may go again");
});

test("a way home (or a search that only ran out of time): nothing is sent", async () => {
  for (const wayHome of ["success", "timeout"]) {
    const s = setup({ wayHome });
    await s.fail(3);
    assert.deepEqual(s.sent, [], wayHome);
    assert.equal(s.searches.length, 1, "one look for a way home");
  }
});

test("failures from different places, at home, far from home, no home, held by Combat or switched off: nothing", async () => {
  const moving = setup(); await moving.fail(1); moving.bot.entity.position = new Vec3(10.5, 64, .5); await moving.fail(1); moving.bot.entity.position = new Vec3(20.5, 64, .5); await moving.fail(1);
  assert.deepEqual(moving.sent, [], "walks that fail along the way are normal");
  for (const [why, o] of [["at home", { home: { x: 5, y: 64, z: 0 } }], ["far away", { home: { x: 5000, y: 64, z: 0 } }], ["no home", { home: null }], ["held", { hold: true }], ["off", { enabled: false }]]) {
    const s = setup(o); await s.fail(3);
    assert.deepEqual(s.sent, [], why);
  }
});

test("the walk's own answer is untouched, and a second install does nothing", async () => {
  const s = setup();
  await assert.rejects(s.bot.pathfinder.goto({}), /No path to the goal/);
  const g = s.bot.pathfinder.goto;
  assert.equal(unstick.install(s.bot, { goals }), null);
  assert.equal(s.bot.pathfinder.goto, g);
});

test("before Mineflayer loads the pathfinder it waits for inject_allowed", () => {
  let hook = null; const bot = { once: (e, f) => { if (e === "inject_allowed") hook = f; } };
  assert.equal(unstick.install(bot, { goals }), null);
  assert.equal(typeof hook, "function");
  bot.pathfinder = { goto: () => Promise.resolve(), getPathFromTo: function* () {}, movements: {} };
  hook();
  assert.equal(bot.pathfinder.__torikUnstick, true);
});
