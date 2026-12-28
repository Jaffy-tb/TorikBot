"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const { Vec3 } = require("vec3");
const { sweep, install, stats, SWEEP_MS } = require("../src/bot/entity-sweep");

// A bot with the chunk columns in `loaded` ("x,z" chunk keys).
function fakeBot(loaded) {
  const bot = new EventEmitter();
  bot.world = { getColumnAt: p => loaded.has(`${Math.floor(p.x / 16)},${Math.floor(p.z / 16)}`) ? {} : undefined };
  bot.entity = { id: 1, type: "player", name: "player", position: new Vec3(8, 64, 8), isValid: true };
  bot.entities = { 1: bot.entity };
  bot.players = {};
  return bot;
}
const ent = (bot, id, o) => (bot.entities[id] = { id, isValid: true, position: new Vec3(0, 0, 0), ...o });

test("drops entities whose chunk the bot doesn't have, like Mineflayer drops a destroyed one", () => {
  const bot = fakeBot(new Set(["0,0", "1,0"]));
  const near = ent(bot, 2, { type: "hostile", name: "zombie", position: new Vec3(20, 64, 3) });
  const far = ent(bot, 3, { type: "hostile", name: "skeleton", position: new Vec3(500, 64, 500) });
  const gonePlayer = ent(bot, 4, { type: "player", name: "player", username: "Steve", position: new Vec3(-900, 70, 40) });
  const newer = ent(bot, 5, { type: "player", name: "player", username: "Alex", position: new Vec3(-900, 70, 40) });
  bot.players.Steve = { username: "Steve", entity: gonePlayer };
  bot.players.Alex = { username: "Alex", entity: { id: 99 } };       // a newer entity for Alex: keep it
  const gone = []; bot.on("entityGone", e => gone.push(e.id));
  const r = sweep(bot);
  assert.strictEqual(r.dropped, 3);
  assert.deepStrictEqual(Object.keys(bot.entities).sort(), ["1", "2"]);
  assert.deepStrictEqual(gone.sort(), [3, 4, 5]);
  assert.strictEqual(far.isValid, false); assert.strictEqual(near.isValid, true);
  assert.strictEqual(bot.players.Steve.entity, null);
  assert.deepStrictEqual(bot.players.Alex.entity, { id: 99 });
  assert.strictEqual(newer.isValid, false);
});

test("never drops the bot itself or what it rides, even outside loaded chunks", () => {
  const bot = fakeBot(new Set());
  const boat = ent(bot, 7, { type: "object", name: "oak_boat", position: new Vec3(1000, 62, 1000) });
  bot.entity.vehicle = boat; bot.entity.position = new Vec3(1000, 62, 1000);
  const r = sweep(bot);
  assert.strictEqual(r.dropped, 0);
  assert.deepStrictEqual(Object.keys(bot.entities).sort(), ["1", "7"]);
});

test("a never-spawned entity in a loaded chunk goes at the second sweep, unless it spawned in between", () => {
  const bot = fakeBot(new Set(["0,0"]));
  const blank = ent(bot, 10, { position: new Vec3(4, 70, 4) });          // made up for a stray packet
  const late = ent(bot, 11, { position: new Vec3(5, 70, 5) });           // its spawn packet comes later
  const real = ent(bot, 12, { type: "animal", name: "cow", position: new Vec3(6, 70, 6) });
  let r = sweep(bot);
  assert.strictEqual(r.dropped, 0, "first sight: kept");
  Object.assign(late, { type: "hostile", name: "zombie" });
  r = sweep(bot, r.seen);
  assert.strictEqual(r.dropped, 1); assert.strictEqual(r.untyped, 1);
  assert.strictEqual(bot.entities[10], undefined);
  assert.ok(bot.entities[11] && bot.entities[12]);
  assert.strictEqual(blank.isValid, false);
});

test("a listener that throws doesn't stop the sweep", () => {
  const bot = fakeBot(new Set(["0,0"]));
  ent(bot, 2, { type: "hostile", name: "zombie", position: new Vec3(300, 64, 300) });
  ent(bot, 3, { type: "hostile", name: "zombie", position: new Vec3(400, 64, 400) });
  bot.on("entityGone", () => { throw new Error("bad listener"); });
  const r = sweep(bot);
  assert.strictEqual(r.dropped, 2);
  assert.deepStrictEqual(Object.keys(bot.entities), ["1"]);
});

test("install sweeps on a timer, says so once, and stops when the bot ends", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const bot = fakeBot(new Set(["0,0"])), logs = [];
  const before = stats.dropped;
  install(bot, (lvl, msg) => logs.push(msg));
  for (let i = 0; i < 150; i++) ent(bot, 100 + i, { type: "hostile", name: "zombie", position: new Vec3(5000 + i, 64, 0) });
  t.mock.timers.tick(SWEEP_MS);
  assert.deepStrictEqual(Object.keys(bot.entities), ["1"]);
  assert.strictEqual(stats.dropped - before, 150);
  assert.strictEqual(logs.length, 1); assert.match(logs[0], /Dropped 150 entities/);
  for (let i = 0; i < 150; i++) ent(bot, 300 + i, { type: "hostile", name: "zombie", position: new Vec3(5000 + i, 64, 0) });
  t.mock.timers.tick(SWEEP_MS);
  assert.strictEqual(logs.length, 1, "only once per session");
  bot.emit("end");
  ent(bot, 999, { type: "hostile", name: "zombie", position: new Vec3(9000, 64, 0) });
  t.mock.timers.tick(SWEEP_MS * 3);
  assert.ok(bot.entities[999], "no sweeps after the bot ended");
});

test("works with the real world and entity classes Mineflayer uses (26.1)", () => {
  const World = require("prismarine-world")("26.1");
  const Chunk = require("prismarine-chunk")("26.1");
  const Entity = require("prismarine-entity")("26.1");
  const world = new World(null, null).sync;
  world.setColumn(0, 0, new Chunk({ minY: -64, worldHeight: 384 }));
  const bot = new EventEmitter();
  bot.world = world; bot.players = {};
  bot.entity = new Entity(1); bot.entity.type = "player"; bot.entity.position = new Vec3(8, 64, 8);
  const near = new Entity(2); near.type = "hostile"; near.name = "zombie"; near.position = new Vec3(10, 64, 12);
  const far = new Entity(3); far.type = "hostile"; far.name = "zombie"; far.position = new Vec3(40, 64, 12);
  const blank = new Entity(4);                         // Mineflayer's fetchEntity for an unknown id: at 0,0,0, no type
  bot.entities = { 1: bot.entity, 2: near, 3: far, 4: blank };
  let r = sweep(bot);
  assert.deepStrictEqual(Object.keys(bot.entities).sort(), ["1", "2", "4"]);
  r = sweep(bot, r.seen);
  assert.deepStrictEqual(Object.keys(bot.entities).sort(), ["1", "2"]);
});

test("rc.90: core_entity_sweep off drops nothing", () => {
  const sw = require("../src/utils/core-switches");
  const bot = fakeBot(new Set(["0,0"]));
  ent(bot, 7, { type: "mob", position: new Vec3(500, 64, 500) });
  sw.on.entitySweep = false;
  try {
    const r = sweep(bot);
    assert.strictEqual(r.dropped, 0);
    assert.ok(bot.entities[7], "still there");
  } finally { sw.on.entitySweep = true; }
  assert.strictEqual(sweep(bot).dropped, 1, "back on: dropped");
});
