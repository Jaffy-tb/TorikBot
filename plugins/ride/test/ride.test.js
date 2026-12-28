const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { Vec3 } = require("vec3");
const { seats, findVehicles, sitDown } = require("../src/seat");

const goals = { GoalNear: class { constructor(x, y, z, r) { Object.assign(this, { x, y, z, r }); } } };
function world(vehicles, { serverSeats = true } = {}) {
  const bot = new EventEmitter();
  bot.entity = { id: 1, position: new Vec3(0, 64, 0) };
  bot.entities = { 1: bot.entity };
  for (const v of vehicles) bot.entities[v.id] = v;
  bot.vehicle = null; bot.walks = [];
  bot.pathfinder = { goto: async g => { bot.walks.push(g); bot.entity.position = new Vec3(g.x - 1, g.y, g.z); }, setGoal() {} };
  bot.clearControlStates = () => {};
  bot.lookAt = async () => {};
  bot.mount = v => { if (!serverSeats || v.refuse) return; setTimeout(() => { bot.vehicle = v; (v.passengers ||= []).push(bot.entity); bot.emit("mount"); }, 10); };
  return bot;
}
const v = (id, name, x, passengers = []) => ({ id, name, position: new Vec3(x, 64, 0), passengers });

test("knows which vehicles can be ridden", () => {
  assert.equal(seats({ name: "minecart" }), 1);
  assert.equal(seats({ name: "chest_minecart" }), 0);
  assert.equal(seats({ name: "oak_boat" }), 2);
  assert.equal(seats({ name: "boat" }), 2);
  assert.equal(seats({ name: "oak_chest_boat" }), 1);
  assert.equal(seats({ name: "bamboo_raft" }), 2);
  assert.equal(seats({ name: "pig" }), 0);
});

test("prefers empty vehicles, then the nearest; skips full ones and those out of range", () => {
  const someone = { id: 9 };
  const bot = world([v(2, "minecart", 3, [someone]), v(3, "oak_boat", 2, [someone]), v(4, "minecart", 8), v(5, "minecart", 40), v(6, "hopper_minecart", 1)]);
  assert.deepEqual(findVehicles(bot, 16).map(e => e.id), [4, 3]);
});

test("walks over, gets in, and reports the vehicle", async () => {
  const bot = world([v(2, "minecart", 10)]);
  const r = await sitDown(bot, goals, { radius: 16 });
  assert.equal(r.vehicle.id, 2); assert.equal(bot.walks.length, 1);
});

test("tries the next vehicle when one refuses, and explains when none work", async () => {
  const a = v(2, "minecart", 2); a.refuse = true;
  let bot = world([a, v(3, "oak_boat", 3)]);
  let r = await sitDown(bot, goals, { confirmMs: 50 });
  assert.equal(r.vehicle.id, 3);
  bot = world([v(2, "minecart", 2)], { serverSeats: false });
  r = await sitDown(bot, goals, { confirmMs: 50 });
  assert.match(r.reason, /minecart at 2, 64, 0: the server didn't seat the bot/);
  assert.match((await sitDown(world([]), goals, { radius: 16 })).reason, /no free minecart or boat within 16 blocks/);
});

test("doesn't trust the pathfinder's 'done' when it never got close", async () => {
  const bot = world([v(2, "minecart", 12)]);
  bot.pathfinder.goto = async () => {};
  const r = await sitDown(bot, goals, { confirmMs: 50 });
  assert.match(r.reason, /couldn't get close/);
});
