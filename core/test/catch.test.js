"use strict";
// Catching deadly falls (src/bot/catch.js), with real bots on a small server that hands out fall damage by the game's rules
// (compared with a real 1.21.11 server, where the same falls end the same way).
const test = require("node:test"), assert = require("node:assert");
const { createWorld, everydayRules, Vec3, goals } = require("./support/walk-world");
const catching = require("../src/bot/catch"), walking = require("../src/bot/walking"), resets = require("../src/bot/route-resets"), switches = require("../src/utils/core-switches");
switches.stop(); switches.start = () => {};   // these tests turn switches themselves; the database, once loaded, would turn them back every 2 s
const wait = ms => new Promise(r => setTimeout(r, ms));
const WATER = [[36, "water_bucket"]], LADDERS = [[36, "ladder", 8]];
// Lets a bot fall from this high over the middle (8.5, 8.5) of a floor whose top is at 65.
async function falls({ build = () => {}, items = [], high = 40, at = [8.5, 8.5], onPlace, floor = "stone", prepare = () => {}, opts = {}, run }) {
  const lines = [], w = await createWorld({ size: 2, hurts: true, onPlace, build: w => { w.fill([0, 64, 0], [16, 64, 16], floor); build(w); } });
  try {
    const bot = await w.join("faller", new Vec3(2.5, 65, 2.5), { items, prepare: b => { catching.install(b, { log: (_l, t) => lines.push(t), ...opts }); prepare(b); } });
    const p = w.players.get("faller"), hand = bot.quickBarSlot; if (run) return await run({ w, bot, p, lines });
    w.teleport(p, new Vec3(at[0], 65 + high, at[1]));
    p.low = Infinity; await wait(100);
    for (const end = Date.now() + 9000; Date.now() < end && !(p.low < 73 && (bot.entity.onGround || bot.entity.isInWater) && !bot.torikCatch.active());) await wait(50);
    await wait(150); return { w, bot, p, lines, hand };
  } finally { w.close(); }
}
const wet = w => { let n = 0; for (let x = 0; x <= 16; x++) for (let z = 0; z <= 16; z++) for (let y = 64; y <= 70; y++) if (w.at(x, y, z).name === "water") n++; return n; };

test("a water bucket takes every fall, from the bag or the hotbar, and the water goes back into it", async () => {
  await Promise.all([[25, 36, [8.5, 8.5]], [40, 20, [8.1, 8.9]], [90, 39, [8.02, 8.5]], [180, 36, [8.5, 8.5]]].map(async ([high, slot, at]) => {
    const { p, w, bot, hand } = await falls({ items: [[slot, "water_bucket"]], high, at });
    assert.equal(p.hurt || 0, 0, `${high}: lost ${p.hurt}`); assert.equal(p.poured, 1); assert.equal(p.scooped, 1); assert.equal(wet(w), 0);
    assert.equal(p.slots.filter(i => i?.name === "water_bucket").length, 1); assert.equal(bot.quickBarSlot, hand);
  }));
});
test("on a busy computer: long and uneven pauses, and a word from before the fall that comes late", async () => {
  const pauses = setInterval(() => { const end = Date.now() + Math.random() * 600; while (Date.now() < end); }, 250);
  try {
    const run = high => falls({ items: [[20, "water_bucket"]], run: async ({ w, bot, p }) => {
      w.teleport(p, new Vec3(8.1, 65 + high, 8.9)); bot._client.write("position", { x: 2.5, y: 65, z: 2.5, onGround: true, flags: { onGround: true, hasHorizontalCollision: false } });
      for (const end = Date.now() + 25000; Date.now() < end && !p.scooped;) await wait(50); await wait(300); return p;
    } });
    for (const p of await Promise.all([25, 40, 90].map(run))) { assert.equal(p.hurt || 0, 0); assert.equal(p.poured, 1); assert.equal(p.scooped, 1); }
  } finally { clearInterval(pauses); }
});
test("a ladder on the wall beside it does as well, and it is taken along", async () => {
  await Promise.all([[25, [6.5, 8.5]], [60, [6.6, 8.2]], [150, [6.45, 8.5]]].map(async ([high, at]) => {
    const { p, w } = await falls({ items: LADDERS, high, at, build: w => w.fill([5, 65, 0], [5, 240, 16], "stone") });
    assert.ok((p.hurt || 0) <= 4, `${high}: lost ${p.hurt}`); assert.equal(p.placed, 1); assert.equal(p.dug, 1);
    for (let y = 65; y < 75; y++) assert.equal(w.at(6, y, 8).name, "air");
  }));
});
test("with nothing to help itself it turns to water or hay close by, also near a home", async () => {
  const pool = w => { w.fill([11, 65, 6], [13, 66, 10], "stone"); w.fill([11, 66, 7], [12, 66, 9], "water"); };
  await Promise.all([falls({ build: pool, high: 45 }), falls({ build: pool, high: 45, items: WATER, prepare: b => { b.torikHome = () => ({ x: 50, y: 65, z: 0 }); } }), falls({ build: w => w.set(10, 65, 9, "hay_block"), high: 45 })].map(async (f, i) => { const { p } = await f; assert.ok((p.hurt || 0) <= (i < 2 ? 0 : 9), `${i}: lost ${p.hurt}`); assert.equal(p.poured || 0, 0); }));
});
test("over leaves, which would soak the water up, it moves to a block that holds it", async () => {
  const { p, w } = await falls({ floor: "oak_leaves", build: w => w.fill([10, 64, 7], [11, 64, 9], "stone"), items: WATER, high: 45 });
  assert.equal(p.hurt || 0, 0); assert.equal(p.poured, 1); assert.equal(wet(w), 0);
});
test("a fall it survives anyway, one near a home and one NoFall looks after: nothing is poured", async () => {
  const before = globalThis.TorikBotShared; let mode = "packet"; globalThis.TorikBotShared = { ...before, combat: { noFall: id => id === 7 ? mode : null } };
  try {
    const low = await falls({ items: WATER, high: 15 }); assert.equal(low.p.poured || 0, 0); assert.equal(low.p.health, 8);
    const home = await falls({ items: WATER, high: 40, prepare: b => { b.torikHome = () => ({ x: 50, y: 65, z: 0 }); } }); assert.equal(home.p.poured || 0, 0); assert.equal(home.p.health, 0);
    const cheat = await falls({ items: WATER, high: 40, opts: { id: 7 } }); assert.equal(cheat.p.poured || 0, 0);
    mode = "bucket"; const both = await falls({ items: WATER, high: 40, opts: { id: 7 } }); assert.equal(both.p.poured || 0, 0);
    const other = await falls({ items: WATER, high: 40, opts: { id: 8 } }); assert.equal(other.p.poured, 1);
  } finally { globalThis.TorikBotShared = before; }
});
test("a bot that NoFall didn't save from a smaller fall doesn't rely on it for the next one", async () => {
  const before = globalThis.TorikBotShared; globalThis.TorikBotShared = { ...before, combat: { noFall: () => "packet" } };
  try {
    await falls({ items: WATER, opts: { id: 7 }, run: async ({ w, p, bot }) => {
      w.teleport(p, new Vec3(8.5, 75, 8.5)); await wait(2500); assert.equal(p.health, 13);
      w.teleport(p, new Vec3(8.5, 105, 8.5)); await wait(4500); assert.equal(p.health, 13); assert.equal(p.poured, 1); assert.equal(bot.torikCatch.active(), false);
    } });
  } finally { globalThis.TorikBotShared = before; }
});
test("the server doesn't let it pour: it says so and goes on, and with the switch off nothing happens", async () => {
  const no = await falls({ items: WATER, high: 40, onPlace: () => false }); assert.equal(no.p.poured || 0, 0); assert.equal(no.bot.torikCatch.active(), false);
  switches.on.fallCatch = false; try { const off = await falls({ items: WATER, high: 40 }); assert.equal(off.p.poured || 0, 0); assert.equal(off.p.health, 0); } finally { switches.on.fallCatch = true; }
});
test("pushed off a high bridge on a walk it lands, takes its water and walks on to its goal", async () => {
  await falls({ items: WATER, prepare: b => { resets.install(b); walking.install(b); }, build: w => { w.fill([0, 100, 3], [16, 100, 5], "stone"); }, run: async ({ w, p, bot }) => {
    bot.pathfinder.setMovements(everydayRules(bot)); w.teleport(p, new Vec3(2.5, 101, 4.5)); await wait(400);
    const walk = bot.pathfinder.goto(new goals.GoalNearXZ(14, 4, 1)); await wait(900); w.teleport(p, new Vec3(bot.entity.position.x, 100.5, 7.2));
    await walk; await wait(300); assert.equal(p.health, 20); assert.equal(p.poured, 1); assert.equal(p.scooped, 1); assert.ok(bot.entity.position.y < 66); assert.ok(Math.abs(bot.entity.position.x - 14.5) < 2.6);
  } });
});
