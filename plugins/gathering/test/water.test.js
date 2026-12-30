// Work in flooded caves and out at sea: up for air in time, not down again to look for land, and hands off the bot
// while another plugin saves it. The walking is the one from the core, as on a real bot.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Vec3 } = require("vec3");
const { createWorld } = require("./support/server");
const { loadPlugin, until } = require("./support/plugin");
const T = { timeout: 130000 }, nap = ms => new Promise(r => setTimeout(r, ms));
const ITEMS = [[36, "diamond_shovel"], [37, "diamond_pickaxe"], [38, "cobblestone", 20]];

// Air under a low roof, and dry land only through a passage under water.
function pocket(k) {
  k.fill([-20, 40, -20], [40, 72, 40], "stone"); k.fill([5, 52, 5], [11, 60, 11], "water"); k.fill([5, 61, 5], [11, 62, 11], "air");
  k.fill([12, 56, 8], [24, 57, 9], "water"); k.fill([25, 56, 6], [31, 60, 11], "water"); k.fill([25, 61, 6], [31, 64, 11], "air"); k.fill([32, 61, 6], [36, 64, 11], "air");
}
// Winding caves, full of water up to a level, with low ceilings under it.
function caves(k) {
  k.fill([-30, 41, -30], [45, 72, 45], "stone");
  for (let x = -30; x < 45; x++) for (let y = 46; y < 66; y++) for (let z = -30; z < 45; z++) {
    const v = Math.sin(x * .21 + 9) * Math.cos(z * .19 + 3) + Math.sin(y * .33 + x * .12 + 15) * .8 + Math.cos(z * .27 - y * .2) * .5;
    if (v > .62) k.set(x, y, z, y <= 60 ? "water" : "air");
  }
  k.fill([6, 55, 6], [10, 60, 10], "water"); k.fill([6, 61, 6], [10, 63, 10], "air");
}
async function dive(build, extra = {}) {
  const w = await createWorld({ physics: true, fallDamage: true, spawn: new Vec3(8, 60, 8), items: ITEMS, build, home: new Vec3(-10, 73, -10) });
  const p = loadPlugin({ jobs: { 1: { fortuneCombine: false, resources: ["dirt"], where: "here", ...extra } } });
  p.join(w.bot); await nap(500);
  p.shared.gathering.collect(1, { item: "cobblestone", count: 400, reason: "a test", where: "here", there: true, keep: true, hold: true, timeoutMs: 600000 }).catch(() => {});
  return { w, p, end: async () => { await p.close(); w.close(); } };
}
async function watched(w, ms) {
  let least = 300; const iv = setInterval(() => { least = Math.min(least, w.log.air); }, 50);
  const end = Date.now() + ms; while (Date.now() < end && w.log.health > 0) await nap(100);
  clearInterval(iv); return least / 15;
}

for (const [name, build] of [["a pocket of air whose only land lies behind a passage under water", pocket], ["flooded caves with low ceilings", caves]])
  test(`keeps breathing in ${name}`, T, async () => {
    const { w, p, end } = await dive(build), least = await watched(w, 90000);
    assert.equal(w.log.drowned || 0, 0, `lost health: ${p.logs.map(l => l.text).slice(-4).join(" | ")}`);
    assert.ok(least >= 5, `air went down to ${least}`); assert.ok(w.log.broken.length >= 10, `only ${w.log.broken.length} blocks`); await end();
  });

test("doesn't touch the controls or the digging while another plugin holds the bot", T, async () => {
  const { w, end } = await dive(pocket), bot = w.bot, touched = [];
  for (let round = 0; round < 4; round++) {
    await until(() => bot.targetDigBlock, 40000, "some digging");
    let drop; bot.torikHold = new Promise(r => { drop = r; }); bot.torikHoldMine = () => false;
    await nap(20);
    const real = {}; for (const m of ["setControlState", "clearControlStates", "stopDigging"]) { real[m] = bot[m]; bot[m] = (...a) => { touched.push(`${m} ${a}`); return real[m].apply(bot, a); }; }
    await nap(1500);
    Object.assign(bot, real); bot.torikHold = null; drop(); await nap(1500);
  }
  assert.deepEqual(touched, []); await end();
});

// Open water with a teleport command: `depth` deep, land from x = 8 + shore on, if any.
async function atSea({ depth = 3, shore = 0, rtp = null, ...world }) {
  const w = await createWorld({ size: 5, physics: true, fallDamage: true, spawn: new Vec3(8, 64, 8), items: ITEMS, rtp, ...world, build: k => {
    k.fill([-80, 65 - depth, -80], [95, 64, 95], "water"); k.fill([-80, 41, -80], [95, 64 - depth, 95], "stone"); k.fill([-44, 41, -44], [-36, 65, -36], "stone");
    if (shore) k.fill([8 + shore, 41, -80], [95, 64, 95], "stone");
  } });
  const p = loadPlugin({ jobs: { 1: { fortuneCombine: false, homeCommand: "", resources: ["diamond"], where: "rtp", rtpCommand: "/rtp", teleportWaitSeconds: 5 } }, running: { 1: true } });
  p.join(w.bot);
  return { w, p, end: async () => { await p.close(); w.close(); } };
}
for (const depth of [3, 20]) test(`stays up in water ${depth} deep until the teleport comes`, T, async () => {
  let gone = 0; const { w, end } = await atSea({ depth, warmup: 6000, rtp: () => { gone++; return new Vec3(-40, 66, -40); } });
  let least = 300; const iv = setInterval(() => { least = Math.min(least, w.log.air); }, 50);
  await until(() => gone, 40000, `the teleport (called off ${w.log.calledOff || 0} times)`); clearInterval(iv);
  assert.equal(w.log.calledOff || 0, 0); assert.ok(least >= 240, `air went down to ${least / 15}`); await end();
});
test("swims to a shore in sight before it waits for the teleport", T, async () => {
  const { w, end } = await atSea({ shore: 20 });
  await until(() => w.log.pos.x >= 28 && w.log.pos.y >= 65, 40000, "the shore"); assert.equal(w.log.chat.length, 0); await end();
});
test("when the teleport never works it swims to land further off", { timeout: 220000 }, async () => {
  const { w, end } = await atSea({ depth: 20, shore: 50 });
  let least = 300; const iv = setInterval(() => { least = Math.min(least, w.log.air); }, 50);
  await until(() => w.log.pos.x >= 58 && w.log.pos.y >= 65, 200000, "land"); clearInterval(iv);
  assert.ok(least >= 240, `air went down to ${least / 15}`); await end();
});
