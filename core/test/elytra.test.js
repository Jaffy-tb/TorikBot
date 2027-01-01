"use strict";
// Long trips with an elytra (bot/elytra): the numbers of gliding, what it needs from the bag, and whole flights
// with a real bot on a made-up server that follows the game's rules.
const { test: realTest } = require("node:test"), assert = require("node:assert/strict");
// ELYTRA_PART=2/4: only every fourth test, from the second on (the parts can run side by side).
const [PART, PARTS] = (process.env.ELYTRA_PART || "1/1").split("/").map(Number); let nr = 0;
const test = (...a) => { if (nr++ % PARTS === PART - 1) realTest(...a); };
require("../src/bot/tick-check").install();
const mineflayer = require("mineflayer"), { pathfinder, Movements, goals } = require("mineflayer-pathfinder");
const { createGlideServer } = require("./support/glide-server");
const elytra = require("../src/bot/elytra"), { settings } = elytra, speed = require("../src/bot/speed");
const { step, DEG } = require("../src/bot/elytra/physics"), { harmless, usable, wear } = require("../src/bot/elytra/gear");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms, what) => { for (const t = Date.now(); !fn();) { if (Date.now() - t > ms) assert.fail("waited too long: " + what); await sleep(20); } };
const memory = () => { const m = new Map(), l = {}; return { prepare: q => ({ get: k => m.has(k) ? { value: m.get(k) } : undefined, run: (k, v) => { m.set(k, v); } }), onOtherWrite: (k, f) => { l[k] = f; }, wrote: (k, v) => { m.set(k, JSON.stringify(v)); l[k]?.(); }, m }; };
const flat = () => [[60, 63, "dirt"], [64, 64, "grass_block"]];
const lines = [];

async function on(options, run) {
  const { choice = { on: true }, ready, version = "1.21.4", ...rest } = options, server = await createGlideServer({ version, blocks: flat, spawn: { x: -119.5, y: 65, z: 8.5 }, ...rest });
  settings._use({ db: memory() }); if (choice) settings.choose(choice); speed.useDb(memory()); speed._reset(); elytra._reset(); lines.length = 0;
  let bot; const join = async () => {
    bot = mineflayer.createBot({ host: "127.0.0.1", port: server.port, username: "glidetest", version, auth: "offline", hideErrors: true });
    speed.install(bot, 1); bot.loadPlugin(pathfinder); elytra.install(bot, { ready, log: (l, t) => { lines.push(t); if (process.env.VERBOSE) console.log(t); } });
    await new Promise((ok, no) => { bot.once("spawn", ok); bot.once("error", no); bot.once("end", r => no(new Error("ended " + r))); });
    const m = new Movements(bot); m.canDig = false; bot.pathfinder.setMovements(m); return bot;
  };
  if (process.env.TRACE) setInterval(() => { const p = bot?.entity?.position; if (p) console.log(`${elytra.of(bot)?.pilot.phase} ${p} ${bot.entity.velocity} pitch ${(bot.entity.pitch * 57.3).toFixed(0)} fly ${bot.entity.elytraFlying} rockets ${server.glide.used} opened ${server.glide.opened} on ${bot.entity.onGround}`); }, +process.env.TRACE).unref();
  try { await join(); await until(() => bot.entity.onGround || server.rejoins, 5000, "it stands"); await sleep(300); await run({ server, bot, f: elytra.of(bot), join, get b() { return bot; } }); } finally { try { bot.end(); } catch {} server.close(); await sleep(50); }
}
const off = (bot, to) => Math.hypot(bot.entity.position.x - to.x - 0.5, bot.entity.position.z - to.z - 0.5);
const soft = server => { assert.deepEqual(server.log.hurt, []); assert.deepEqual(server.log.kicks, []); assert.equal(server.log.insideBlock, 0); assert.ok(server.glide.landings.every(v => v > -0.5), `came down at ${server.glide.landings}`); };
const TO = { x: 90, y: null, z: 8 };   // from x -120

test("gliding in numbers: ten along for each one down, nose up it sinks slowly, a rocket is good for hundreds of blocks", () => {
  const s = () => ({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 }), run = (o, pitch, n, boost = 0) => { for (let i = 0; i < n; i++) step(o, 0, pitch * DEG, i < boost); return o; };
  const level = run(s(), 0, 400), y = level.y, z = level.z; run(level, 0, 100);
  const down = (y - level.y) / 100, along = (z - level.z) / 100; assert.ok(along > 1.4 && along < 1.6, `${along}`); assert.ok(down > 0.13 && down < 0.17, `${down}`); assert.equal(Math.round(level.x), 0);
  for (const from of [1.6, 0.3]) { const o = { ...s(), vz: -from }; run(o, 38, 80); assert.ok(Math.hypot(o.vx, o.vz) < 0.5 && o.vy > -0.35, `${o.vz} ${o.vy}`); }
  const o = run(run(s(), 36, 24, 24), 36, 20); let ticks = 0; while (o.y > 0 && ticks++ < 5000) step(o, 0, 0, false); assert.ok(-o.z > 420, `${-o.z}`);
});
test("the setting: off from the start, for all bots or some, rests until chosen again, seen in other threads", () => {
  const db = memory(); settings._use({ db }); let told = 0; const count = () => told++; settings.events.on("change", count);
  assert.equal(settings.allows(1), false); assert.throws(() => settings.choose({ on: "yes" })); assert.throws(() => settings.choose({ on: true, bots: 3 })); assert.throws(() => settings.choose());
  settings.choose({ on: true }); assert.equal(settings.allows(1), true); settings.choose({ on: true, bots: ["2"] }); assert.equal(settings.allows(1), false); assert.equal(settings.allows(2), true); settings.choose({ on: true, bots: [] }); assert.equal(settings.allows(2), false);
  settings.rest("a test", 1000); assert.equal(settings.resting().why, "a test"); settings.choose({ on: true }); assert.equal(settings.resting(), null);
  db.wrote("elytra", { on: false }); assert.equal(settings.allows(1), false); assert.ok(told >= 6); settings.events.off("change", count);
  settings.tookOff(4, "diamond_chestplate"); settings._use({ db }); assert.equal(settings.plate(4), "diamond_chestplate"); assert.equal(settings.plate(5), null); settings.tookOff(4, null); assert.equal(settings.plate(4), null);
});
test("only rockets without a star, and no elytra that is nearly worn out", () => {
  const rocket = (more = {}) => ({ name: "firework_rocket", count: 3, ...more }), wings = used => ({ name: "elytra", maxDurability: 432, durabilityUsed: used });
  assert.equal(harmless(rocket()), true); assert.equal(harmless({ name: "stone" }), false); assert.equal(harmless(null), false);
  assert.equal(harmless(rocket({ components: [{ type: "fireworks", data: { flightDuration: 1, explosions: [] } }] })), true); assert.equal(harmless(rocket({ components: [{ type: "fireworks", data: { flightDuration: 1, explosions: [{ shape: 1 }] } }] })), false);
  const old = list => rocket({ nbt: { type: "compound", value: { Fireworks: { type: "compound", value: { Flight: { type: "byte", value: 1 }, Explosions: { type: "list", value: { type: "compound", value: list } } } } } } }); assert.equal(harmless(old([])), true); assert.equal(harmless(old([{}])), false);
  assert.equal(wear(wings(32)), 400); assert.equal(usable(wings(0)), true); assert.equal(usable(wings(400)), false); assert.equal(usable({ name: "diamond_chestplate" }), false);
});
for (const version of ["1.21.4", "26.1"]) test(`${version}: a trip: elytra on, up, along, softly down on open ground, chestplate back on; then it walks`, { timeout: 90000 }, () => on({ version, items: [["diamond_chestplate", 6, 1], ["elytra", 9, 1], ["firework_rocket", 10, 16]] }, async ({ server, bot, f }) => {
  assert.equal(f.why(), null); assert.equal(await f.trip(TO), true);
  soft(server); assert.ok(off(bot, TO) >= 28 && off(bot, TO) < 110, `${off(bot, TO)}`); assert.equal(bot.entity.onGround, true); assert.equal(server.glide.opened, 1); assert.ok(server.glide.used <= 3, `${server.glide.used} rockets`);
  assert.equal(server.glide.slots[6].name, "diamond_chestplate"); assert.equal(settings.plate(1), null); assert.equal(bot.torikFlying, false); assert.match(lines.join(), /flew \d+ blocks/); assert.doesNotMatch(lines.join(), /-?\d+[ ,]+-?\d+[ ,]+-?\d+/, "never where");
  const p = bot.entity.position.clone(); await bot.pathfinder.goto(new goals.GoalNearXZ(p.x + 6, p.z, 1)); assert.ok(bot.entity.position.x > p.x + 4);
}));
test("nothing happens without an elytra, with too few rockets, for a short way, or when it is switched off", { timeout: 60000 }, async () => {
  for (const [o, why, to = TO] of [[{ items: [["firework_rocket", 10, 16]] }, /no elytra/], [{ items: [["elytra", 9, 1], ["firework_rocket", 10, 2]] }, /fewer than 3 rockets/], [{ choice: null }, /switched off/], [{ choice: { on: true, bots: [2] } }, /switched off/], [{}, null, { x: 60, y: null, z: 8 }]])
    await on({ size: 8, ...o }, async ({ server, bot, f }) => {
      if (why) assert.match(f.why(), why); else assert.equal(f.why(), null); const p = bot.entity.position.clone();
      assert.equal(await f.trip(to), false); assert.equal(server.glide.clicks, 0); assert.equal(bot.entity.position.distanceTo(p), 0);
      assert.equal(elytra.api.can(bot), !why); assert.equal(elytra.api.can(null), false); assert.equal(await elytra.api.trip(null, to), false);
    });
});
test("a server that doesn't open the wings: it stands where it stood and walks; the third time all bots do, for a day", { timeout: 60000 }, () => on({ size: 8, rules: { wings: false } }, async ({ server, bot, f }) => {
  const p = bot.entity.position.clone(), now = Date.now; let later = 0; Date.now = () => now() + later;
  try { for (let i = 0; i < 3; i++) { assert.equal(await f.trip({ x: 260, y: null, z: 8 }), false); later += 3600000 / 5; assert.equal(!!settings.resting(), i === 2); } } finally { Date.now = now; }
  assert.ok(bot.entity.position.distanceTo(p) < 5); assert.equal(server.glide.used, 0); soft(server); assert.match(f.why(), /doesn't let bots glide/); assert.equal(bot.torikFlying, false);
}));
test("rockets that show up late: it jumps again instead of giving up", { timeout: 60000 }, () => on({ rules: { lag: 600 } }, async ({ server, bot, f }) => { assert.equal(await f.trip(TO), true); soft(server); assert.ok(off(bot, TO) < 110); }));
test("a walk asked for in the air waits until it has landed", { timeout: 60000 }, () => on({}, async ({ server, bot, f }) => {
  const trip = f.trip(TO); await until(() => f.pilot.phase === "along", 15000, "in the air");
  const p = bot.entity.position.clone(); assert.equal(bot.pathfinder.isMoving(), true); await bot.pathfinder.goto(new goals.GoalNearXZ(p.x, p.z + 12, 2));
  await trip; soft(server); assert.equal(bot.entity.onGround, true); assert.ok(Math.hypot(bot.entity.position.x - p.x, bot.entity.position.z - p.z - 12) < 4); assert.equal(settings.resting(), null);
}));
test("another walk while it still gets ready: no flight, and the walk goes on", { timeout: 60000 }, () => on({}, async ({ server, bot, f }) => {
  const trip = f.trip(TO); await sleep(120); const p = bot.entity.position.clone(); await bot.pathfinder.goto(new goals.GoalNearXZ(p.x, p.z + 10, 1));
  assert.equal(await trip, false); assert.equal(server.glide.opened, 0); assert.equal(f.why(), null); assert.ok(bot.entity.position.z > p.z + 8);
}));
test("an elytra that is nearly worn out, for a long way: it comes down in time", { timeout: 60000 }, () => on({ items: [["elytra", 9, 1, 392], ["firework_rocket", 10, 9]] }, async ({ server, bot, f }) => {
  await f.trip({ x: 5000, y: null, z: 8 }); soft(server); assert.equal(bot.entity.onGround, true); assert.match(lines.join(), /nearly worn out/); assert.ok(bot.entity.position.x > -40 && bot.entity.position.x < 235);
}));
test("a fall with the elytra on, and coming back into the game in mid-glide: it lands softly", { timeout: 60000 }, () => on({ items: [["elytra", 6, 1]] }, async ({ server, bot, f, join }) => {
  server.teleport({ x: 8.5, y: 130, z: 8.5 }); await until(() => bot.entity.position.y > 100, 3000, "up there"); await until(() => bot.entity.onGround && bot.entity.position.y < 70, 30000, "down"); soft(server); assert.equal(f.pilot.stats.saved, 1);
  // Also with the setting off by now: nobody else would steer.
  settings.choose({ on: false }); server.rejoins = true; server.rejoin = { x: 8.5, y: 120, z: 8.5 }; bot.end(); await sleep(300);
  const b = await join(); await until(() => elytra.of(b).pilot.flying, 5000, "it steers"); await until(() => b.entity.onGround && b.entity.position.y < 70, 30000, "down again"); soft(server); assert.equal(server.glide.opened, 1, "its wings were open already");
}));
test("a long walk asks for a flight before each leg, and does without", { timeout: 60000 }, async t => {
  const { createWorld, everydayRules, Vec3 } = require("./support/walk-world"), { hike } = require("../src/shared/hike");
  const w = await createWorld({ size: 5, build: ({ fill }) => fill([-70, 64, -70], [70, 64, 70], "stone") }); t.after(() => w.close());
  const bot = await w.join("walker", new Vec3(0.5, 65, 0.5)); bot.pathfinder.setMovements(everydayRules(bot));
  const asked = []; bot.torikElytra = { trip: async to => { asked.push(to.x); return false; } };
  assert.deepEqual(await hike(bot, { x: 40, y: null, z: 0 }, { quiet: 1000 }), { ok: true }); assert.ok(asked.length && asked.every(x => x === 40));
});
const chestAt = (id, x, more = {}) => ({ id, x, y: 65, z: 0, ...more });
// A storage with rows as the storage plugin and Your chests give them, and a bot that stands beside its chests.
function stocked(stock, { bag = [], free = 20, block = () => "chest" } = {}) {
  const { Vec3 } = require("vec3"), slots = Array(46).fill(null); let n = 9; for (const i of bag) slots[n++] = i; for (let i = n; i < 45 - free; i++) slots[i] = { name: "dirt", count: 64 };
  const bot = { torikId: 1, entity: { position: new Vec3(0, 65, 0) }, blockAt: p => ({ name: block(p) }), registry: {}, inventory: { slots, items: () => slots.map((i, slot) => i && Object.assign(i, { slot })).filter(Boolean) } };
  const api = { sources: (name, o) => { assert.equal(o.plain, false); return stock.filter(r => r.desc.name === name).map(r => ({ plain: !r.desc.components && !r.desc.enchants && !r.desc.customName, chest: chestAt(1, 5), ...r })); }, reportContents() {} };
  globalThis.TorikBotShared = { storage: api }; return { bot, api, gear: require("../src/bot/elytra/gear").createGear(bot, { settings }) };
}
const row = (name, count = 1, desc = {}, more = {}) => ({ count, desc: { name, ...desc }, ...more }), starred = { components: [{ type: "fireworks", data: { explosions: [{}] } }] };
test("what it would take out of storage: a good elytra and rockets without a star, or what they are made of; else nothing at all", t => {
  t.after(() => { delete globalThis.TorikBotShared; });
  const supply = require("../src/bot/elytra/supply"), plan = (stock, o) => { const s = stocked(stock, o); return supply.plan(s.bot, s.gear, 3); }, wings = row("elytra"), rockets = row("firework_rocket", 64), makings = [row("paper", 9), row("gunpowder", 4)];
  let p = plan([wings, rockets]); assert.equal(p.short, 16); assert.equal(p.make, 0); assert.equal(p.wings.length, 1); assert.equal(p.plain, true);
  p = plan([wings, row("firework_rocket", 64, starred), ...makings]); assert.equal(p.rockets.length, 0); assert.equal(p.make, 4);
  for (const bad of [row("elytra", 1, { damage: 420 }), row("elytra", 1, { customName: "Mine" }), row("elytra", 1, { enchants: [{ name: "binding_curse", level: 1 }] }), { ...wings, chest: chestAt(2, 200) }]) assert.match(plan([bad, rockets]).why, /no good elytra/);
  assert.equal(plan([row("elytra", 1, { enchants: [{ name: "unbreaking", level: 3 }] }), rockets]).plain, false);
  assert.match(plan([wings, row("firework_rocket", 64, starred), row("paper", 9)]).why, /no rockets/); assert.match(plan([wings, rockets], { free: 3 }).why, /too full/);
  assert.match(plan([wings, rockets], { block: () => "stone" }).why, /no good elytra/);   // the same numbers in another world
  const has = [{ name: "elytra", count: 1 }, { name: "firework_rocket", count: 5 }];
  assert.equal(plan([], { bag: [has[0], { name: "firework_rocket", count: 9 }] }), null); assert.equal(plan([rockets], { bag: has }).short, 11);
  p = plan([], { bag: has }); assert.ok(!p.why && !p.rockets.length && !p.make, "enough for this flight, and nothing to add");
  const s = stocked([wings, rockets]); s.api.storageBot = () => s.bot; assert.match(supply.plan(s.bot, s.gear, 3).why, /no storage/);
  s.bot.torikAlone = () => true; assert.match(supply.plan(s.bot, s.gear, 3).why, /no storage/); globalThis.TorikBotShared.storage = { version: 0 }; delete s.bot.torikAlone; assert.match(supply.plan(s.bot, s.gear, 3).why, /no storage/);
});
test("taking it: rockets first, the rest made in the bag, and no elytra when there are none after all", async t => {
  const supply = require("../src/bot/elytra/supply"), chests = require("../src/shared/trade/chests"), clicks = require("../src/shared/clicks"), was = { ...chests }, craft = clicks.craftStep;
  t.after(() => { Object.assign(chests, was); clicks.craftStep = craft; delete globalThis.TorikBotShared; });
  for (const [stock, bag, want, gives = 99] of [
    [[row("elytra"), row("firework_rocket", 64)], [], ["take 16 firework_rocket", "take 1 elytra"]],
    [[row("elytra"), row("firework_rocket", 4), row("paper", 64), row("gunpowder", 64)], [], ["take 16 firework_rocket", "take 4 gunpowder", "take 4 paper", "make 4", "take 1 elytra"]],
    [[row("elytra"), row("firework_rocket", 64)], [{ name: "elytra", count: 1, maxDurability: 432, durabilityUsed: 430 }], ["take 16 firework_rocket", "take 1 elytra", "back"]],
    [[row("elytra"), row("firework_rocket", 64)], [], ["take 16 firework_rocket"], 0]]) {
    const { bot, api, gear } = stocked(stock, { bag }), did = [], give = (name, count) => { bot.inventory.slots[bot.inventory.slots.indexOf(null, 9)] = { name, count }; };
    chests.takeFromNetwork = async (b, o) => { assert.equal(o.api, api); assert.equal(o.exact, true); did.push(`take ${o.need} ${o.item}`); const got = Math.min(gives, o.need, stock.filter(r => r.desc.name === o.item).reduce((n, r) => n + r.count, 0)); if (got) give(o.item, got); return { got, problems: [] }; };
    chests.putIntoNetwork = async (b, o) => { did.push("back"); assert.equal(bot.inventory.items().filter(o.pick).length, 1); return {}; }; clicks.craftStep = async (b, w, step, n) => { did.push(`make ${n}`); give("firework_rocket", n * 3); return n; };
    await supply.fetch(bot, gear, supply.plan(bot, gear, 3), { walk: async () => {}, check: () => {} }); assert.deepEqual(did, want); assert.equal(!!gear.wings(), gives > 0);
  }
});
const ROOF = (x, z) => [...flat(), ...(x >= -126 && x <= -114 && z >= 2 && z <= 14 ? [[69, 69, "oak_planks"], ...((x === -126 || x === -114 || z === 2 || z === 14) && !(x === -120 && z === 14) ? [[65, 68, "oak_planks"]] : [])] : [])];
test("indoors without an elytra: it gets one from the chests, walks out and flies; it asks again only later; another walk ends the fetching", { timeout: 90000 }, async t => {
  const supply = require("../src/bot/elytra/supply"), was = { ...supply }; t.after(() => Object.assign(supply, was));
  await on({ items: [], blocks: ROOF }, async ({ server, bot, f }) => {
    let asked = 0, gives = null; supply.plan = () => { asked++; return gives ? {} : { why: "there is no good elytra in the chests close by" }; };
    assert.equal(await f.trip(TO), false); assert.match(f.why(), /no elytra.*, and there is no good elytra in the chests/); assert.equal(await f.supply(), false); assert.equal(asked, 1);
    const now = Date.now; Date.now = () => now() + 61000; t.after(() => { Date.now = now; });
    gives = async (b, gear, p, { walk, check }) => { const { x, y, z } = bot.entity.position; bot.pathfinder.setGoal(null); await walk(new goals.GoalNear(x + 3, y, z, 1)); check(); assert.equal(bot.pathfinder.movements.canDig, false); server.give([["elytra", 9, 1], ["firework_rocket", 10, 16]]); await until(() => gear.wings(), 3000, "in the bag"); };
    supply.fetch = async () => { throw new Error("no way to the chest"); }; assert.equal(await f.supply(), false); assert.match(f.why(), /no way to the chest/); assert.equal(await f.supply(), false); assert.equal(asked, 2);
    Date.now = () => now() + 61000 + 11 * 60000; let stopped = null;
    supply.fetch = async (b, g, p, { walk, check }) => { const w = walk(new goals.GoalNear(-124, 65, 4, 0)); await sleep(150); bot.pathfinder.setGoal(new goals.GoalNear(-116, 65, 12, 0)); await w.catch(e => { stopped = e; }); check(); };
    assert.equal(await f.supply(), false); assert.ok(stopped); bot.pathfinder.setGoal(null); Date.now = () => now() + 14 * 60000;
    supply.fetch = gives; const m = bot.pathfinder.movements; assert.equal(await f.trip(TO), true); assert.equal(bot.pathfinder.movements, m); soft(server); assert.equal(server.glide.opened, 1); assert.equal(f.why(), null);
  });
});
test("a bot that may glide keeps its elytra and rockets when its bag is emptied", () => {
  settings._use({ db: memory() }); const { keeps } = elytra.api, r = { name: "firework_rocket" }; assert.equal(keeps(1, r), false);
  settings.choose({ on: true, bots: [1] }); assert.equal(keeps(1, r), true); assert.equal(keeps(2, r), false); assert.equal(keeps(1, { name: "elytra" }), true); assert.equal(keeps(1, { name: "dirt" }), false);
});
