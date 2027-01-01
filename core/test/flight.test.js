"use strict";
// Flying (bot/flight): the rescue from a deadly fall, the test on a server, and flying beside walking,
// with a real bot on made-up servers that follow the game's rules.
const { test: realTest } = require("node:test");
// FLIGHT_PART=2/6: only every sixth test, from the second on (the parts can run side by side).
const [PART, PARTS] = (process.env.FLIGHT_PART || "1/1").split("/").map(Number); let nr = 0;
const test = (...a) => { if (nr++ % PARTS === PART - 1) realTest(...a); };
const assert = require("node:assert/strict");
require("../src/bot/tick-check").install();
const mineflayer = require("mineflayer");
const { pathfinder, Movements, goals } = require("mineflayer-pathfinder");
const { Vec3 } = require("vec3");
const { createFlightServer } = require("./support/flight-server");
const flight = require("../src/bot/flight"), permit = flight.permit, speed = require("../src/bot/speed");
const VERSIONS = (process.env.FLIGHT_VERSIONS || "1.21.4,26.1").split(",");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms, what) => { for (const t = Date.now(); !fn();) { if (Date.now() - t > ms) assert.fail("waited too long: " + what); await sleep(20); } };
const memory = () => { const m = new Map(); return { prepare: q => ({ get: k => m.has(k) ? { value: m.get(k) } : undefined, run: (k, v) => { m.set(k, v); } }) }; };
const flat = () => [[60, 64, "stone"]];
const lines = [];

async function on(options, run) {
  const { choice = "try", mode = "fast", known, homeAt = null, ready, prepare, ...rest } = options;
  const server = await createFlightServer({ version: VERSIONS[0], blocks: flat, ...rest });
  permit._use({ db: memory(), address: () => ({ host: "test.invalid", port: 1 }) }); permit.choose(choice);
  if (known === "yes") permit.plainYes("test"); if (known === "no") permit.plainNo("test");
  speed.useDb(memory()); speed._reset(); speed.useMode(mode); flight._reset(); lines.length = 0;
  let bot;
  const join = async () => {
    bot = mineflayer.createBot({ host: "127.0.0.1", port: server.port, username: "flytest", version: server.version, auth: "offline", hideErrors: true });
    speed.install(bot, 1); bot.loadPlugin(pathfinder); prepare?.(bot); bot.once("inject_allowed", () => { if (homeAt) bot.torikHome = () => homeAt; });
    flight.install(bot, { ready, log: (l, t) => { lines.push(t); if (process.env.VERBOSE) console.log(t); } });
    await new Promise((ok, no) => { bot.once("spawn", ok); bot.once("error", no); bot.once("end", r => no(new Error("ended " + r))); });
    const m = new Movements(bot); m.canDig = false; m.allow1by1towers = false; m.scafoldingBlocks = []; bot.pathfinder.setMovements(m);
    return bot;
  };
  try { await join(); await run({ server, bot, f: flight.of(bot), join, get b() { return bot; } }); } finally { try { bot.end(); } catch {} server.close(); await sleep(50); }
}
const stands = bot => until(() => bot.entity.onGround, 5000, "it stands");
const push = (bot, x, z) => { bot.entity.position.x += x; bot.entity.position.z += z; };
// A platform over the void in the End.
const platform = (x, z) => (Math.abs(x - 8) <= 4 && Math.abs(z - 8) <= 4 ? [[60, 64, "end_stone"]] : null);
const END = { world: "the_end", blocks: platform };

for (const version of VERSIONS) test(`${version}: a bot that falls into the void flies back up and stands where it stood`, { timeout: 60000 }, () => on({ ...END, version, known: "yes", mode: "vanilla", rules: { allowFlight: true } }, async ({ server, bot, f }) => {
  await stands(bot); await sleep(200);
  push(bot, 5.5, 0);
  await until(() => bot.entity.position.y < 61, 5000, "it falls");
  await until(() => bot.entity.onGround && bot.entity.position.y === 65, 15000, "it is back up");
  await sleep(400);
  assert.equal(f.pilot.saved, 1); assert.deepEqual(server.log.hurt, []); assert.deepEqual(server.log.kicks, []); assert.equal(server.log.deaths, 0);
  assert.equal(bot.entity.onGround, true); assert.equal(server.log.insideBlock, 0);
}));
test("not tried yet on this server: it flies out of the void all the same, but not when flying is known to be refused or switched off", { timeout: 90000 }, async () => {
  await on({ ...END, rules: { allowFlight: true } }, async ({ bot, f }) => { await stands(bot); await sleep(200); push(bot, 5.5, 0); await until(() => f.pilot.saved === 1, 15000, "saved"); });
  for (const o of [{ known: "no" }, { choice: "off", known: "yes" }, { choice: "permission", known: "yes" }]) await on({ ...END, rules: { allowFlight: true }, ...o }, async ({ bot, f }) => { await stands(bot); await sleep(200); push(bot, 5.5, 0); await until(() => bot.entity.position.y < -30, 15000, "it goes on falling"); assert.equal(f.pilot.flying, false); });
});
test("logging in: falling through an empty lobby is no danger, whatever the choice; a fall after that is", { timeout: 60000 }, async () => {
  for (const o of [{ choice: "off" }, { known: "yes" }, {}]) {
    let online = 0;
    await on({ ...END, ...o, ready: () => online > 0 && Date.now() >= online, rules: { allowFlight: true, lobby: 2500 } }, async ({ server, bot, f }) => {
      online = Date.now() + 1800;   // the login is confirmed a moment before the real world comes
      let flew = false; bot.on("physicsTick", () => { if (f.pilot.flying && !server.arrived) flew = true; });
      await until(() => server.arrived, 6000, "the real world"); await stands(bot); await sleep(300);
      assert.equal(flew, false); assert.equal(f.pilot.saved, 0); assert.deepEqual(lines, []); assert.deepEqual(server.log.chat, []);
      push(bot, 5.5, 0);
      if (o.choice === "off") { await until(() => lines.length, 8000, "it says so"); assert.match(lines[0], /void/); } else await until(() => f.pilot.saved === 1, 15000, "saved");
    });
  }
  // Without a login to wait for, too.
  await on({ ...END, known: "yes", rules: { allowFlight: true, lobby: 1500 } }, async ({ server, bot, f }) => { await until(() => server.arrived, 6000, "the real world"); await stands(bot); assert.equal(f.pilot.saved, 0); assert.deepEqual(lines, []); });
});
test("a server with /fly: asked for on the way down, and it saves the bot", { timeout: 60000 }, () => on({ ...END, choice: "permission", mode: "vanilla", rules: { fly: "yes" } }, async ({ server, bot, f }) => {
  await stands(bot); await f.askCommand();
  assert.equal(permit.command(), "yes"); assert.equal(f.pilot.mayfly(), true);
  server.grant(false); await sleep(100);
  push(bot, 5.5, 0); await until(() => f.pilot.saved === 1, 20000, "saved"); assert.equal(server.log.deaths, 0); assert.deepEqual(server.log.hurt, []);
}));
test("a dive into water, however shallow, is no deadly fall", { timeout: 120000 }, async () => {
  for (const [deep, top] of [[1, 85], [1, 87], [2, 84], [2, 86], [2, 87], [4, 85]]) await on({ known: "yes", spawn: { x: 5.5, y: top + 1, z: 8.5 }, size: 2, blocks: x => x <= 8 ? [[60, top, "stone"]] : [[50, 62 - deep, "stone"], [63 - deep, 62, "water"]], rules: { allowFlight: true } }, async ({ server, bot, f }) => {
    await stands(bot); await sleep(300); bot.pathfinder.goto(new goals.GoalNear(12, 62, 8, 1)).catch(() => {});
    await until(() => bot.entity.position.y < 63.5, 12000, "down"); await sleep(700); assert.ok(bot.entity.position.y < 64, `${deep} deep: ${bot.entity.position}`); assert.equal(f.pilot.saved, 0, lines.join("\n")); assert.deepEqual(server.log.hurt, []);
  });
});
// The walker is told a drop of thirty blocks is fine, and a job that starts over whenever a walk ends.
const cliff = stairs => ({ known: "yes", mode: "vanilla", spawn: { x: 5.5, y: 85, z: 8.5 }, size: 2, rules: { allowFlight: true }, blocks: (x, z) => { const st = stairs && z === 30 && x > 8 && x <= 30 ? 84 - (x - 8) : 60; return x <= 8 ? [[60, 84, "stone"]] : [[60, Math.max(60, st), "stone"]]; } });
const reckless = async (bot, goal) => {
  const m = bot.pathfinder.movements; m.maxDropDown = 40; const said = []; let stop = false;
  (async () => { while (!stop) { try { await bot.pathfinder.goto(goal); said.push("there"); return; } catch (e) { said.push(e.message); } await sleep(300); } })();
  return { said, stop: () => { stop = true; bot.pathfinder.setGoal(null); } };
};
const walks = { prepare: bot => require("../src/bot/walking").install(bot) };
test("saved twice from the same ledge, its walks take the other way down", { timeout: 90000 }, () => on({ ...cliff(true), ...walks }, async ({ server, bot, f }) => {
  await stands(bot); await sleep(300); const job = await reckless(bot, new goals.GoalNear(14, 61, 8, 1));
  try { await until(() => job.said.includes("there"), 60000, "down"); } finally { job.stop(); }
  assert.equal(f.pilot.saved, 2, lines.join("\n")); assert.equal(server.log.deaths, 0);   // with these reckless rules it may jump off the stairs further down and get hurt a little
  assert.ok(lines.some(l => /saved from the same ledge again \(2 at this place\); its walks go another way/.test(l)));
  assert.ok(lines.some(l => /next steps were 9 61 \d+ 24 down.*; under it ground at 61, health 20/.test(l)), lines.join("\n"));
}));
test("saved twice from the same ledge and no other way down: it stays up there", { timeout: 60000 }, () => on({ ...cliff(false), ...walks }, async ({ server, bot, f }) => {
  await stands(bot); await sleep(300); const job = await reckless(bot, new goals.GoalNear(14, 61, 8, 1));
  try { await until(() => job.said.includes("No path to the goal!"), 40000, "gives up"); await sleep(6000); } finally { job.stop(); }
  assert.ok(f.pilot.saved >= 2 && f.pilot.saved <= 4, lines.join("\n")); assert.equal(bot.entity.position.y, 85); assert.ok(job.said.includes("No path to the goal!"), job.said.join()); assert.deepEqual(server.log.hurt, []);
}));
test("a third fall from the same ledge, whatever pushes it: it isn't put back there", { timeout: 90000 }, async () => {
  await on({ ...cliff(false) }, async ({ server, bot, f }) => {
    await stands(bot); await sleep(300);
    for (let k = 1; k <= 3; k++) { await until(() => bot.entity.onGround && !f.pilot.saving, 8000, "stands"); await sleep(200); bot.entity.position.x = 9.5; bot.entity.position.z = 8.5; await until(() => f.pilot.saved === k, 15000, `saved ${k}`); await sleep(200); assert.equal(bot.entity.position.y, k < 3 ? 85 : 61, lines.join("\n")); }
    assert.deepEqual(server.log.hurt, []);
  });
  // Over the void: to another place it knows, on the far side of the platform.
  await on({ ...END, known: "yes", rules: { allowFlight: true } }, async ({ server, bot, f }) => {
    await stands(bot); await bot.pathfinder.goto(new goals.GoalNear(4, 65, 4, 0)); await bot.pathfinder.goto(new goals.GoalNear(12, 65, 8, 0));
    for (let k = 1; k <= 3; k++) { await sleep(300); if (k === 3) assert.ok(bot.entity.position.x > 9); bot.entity.position.x = 14; await until(() => f.pilot.saved === k, 15000, `saved ${k}`); }
    await stands(bot); assert.equal(bot.entity.position.y, 65); assert.ok(bot.entity.position.distanceTo(new Vec3(12.5, 65, 8.5)) > 3.5, String(bot.entity.position)); assert.deepEqual(server.log.hurt, []);
  });
});
test("a deadly fall is broken, a harmless one is let be, and jumping down a little changes nothing", { timeout: 60000 }, () => on({ known: "yes", spawn: { x: 8.5, y: 105, z: 8.5 }, blocks: (x, z) => Math.abs(x - 8) <= 3 && Math.abs(z - 8) <= 3 ? [[60, 64, "stone"], [104, 104, "stone"]] : [[60, 64, "stone"]], rules: { allowFlight: true } }, async ({ server, bot, f }) => {
  await stands(bot); await sleep(200); push(bot, 4.5, 0);
  await until(() => f.pilot.saved === 1, 15000, "saved"); await sleep(300); assert.deepEqual(server.log.hurt, []); assert.equal(Math.round(bot.entity.position.y), 105);
  await sleep(200); server.teleport({ x: 20.5, y: 72, z: 20.5 }); await sleep(200);
  await until(() => bot.entity.onGround, 8000, "lands"); await sleep(200); assert.equal(f.pilot.saved, 1, "seven blocks don't kill"); assert.equal(server.log.hurt.length, 1);
}));
for (const choice of ["off", "try"]) test(`a deadly fall with Combat's NoFall is let be, without a warning (flying: ${choice})`, { timeout: 60000 }, async () => {
  const shared = globalThis.TorikBotShared ||= {}, had = shared.combat; shared.combat = { noFall: () => "packet" };
  try {
    await on({ choice, known: choice === "try" ? "yes" : undefined, spawn: { x: 8.5, y: 105, z: 8.5 }, blocks: (x, z) => Math.abs(x - 8) <= 3 && Math.abs(z - 8) <= 3 ? [[60, 64, "stone"], [104, 104, "stone"]] : [[60, 64, "stone"]], rules: { allowFlight: true } }, async ({ bot, f }) => {
      await stands(bot); await sleep(200); push(bot, 4.5, 0);
      await until(() => bot.entity.onGround && bot.entity.position.y < 70, 15000, "lands"); await sleep(200);
      assert.equal(f.pilot.saved, 0); assert.ok(!lines.some(l => /A deadly fall|Broke/.test(l)), lines.join("\n"));
      const told = lines.filter(l => /^Falls about 40 blocks; NoFall takes care of it/.test(l)); assert.equal(told.length, 1, lines.join("\n"));
    });
  } finally { shared.combat = had; }
});
test("without NoFall and with flying switched off, a deadly fall is still warned of", { timeout: 60000 }, () => on({ choice: "off", spawn: { x: 8.5, y: 105, z: 8.5 }, blocks: (x, z) => Math.abs(x - 8) <= 3 && Math.abs(z - 8) <= 3 ? [[60, 64, "stone"], [104, 104, "stone"]] : [[60, 64, "stone"]], rules: { allowFlight: true } }, async ({ bot }) => {
  await stands(bot); await sleep(200); push(bot, 4.5, 0); await until(() => lines.some(l => /A deadly fall: can't fly out of it/.test(l)), 15000, "the warning");
}));
test("lava: it flies out and stands beside it", { timeout: 60000 }, () => on({ known: "yes", blocks: (x, z) => x >= 12 && x < 18 ? [[60, 61, "stone"], [62, 64, "lava"]] : [[60, 64, "stone"]], rules: { allowFlight: true } }, async ({ server, bot, f }) => {
  await stands(bot); await sleep(200); for (let i = 0; i < 4; i++) { push(bot, 1, 0); await sleep(60); }
  push(bot, 1, 0); await until(() => f.pilot.saved >= 1, 15000, "out of the lava"); await sleep(300);
  assert.ok(bot.entity.onGround && bot.entity.position.x < 12.3, String(bot.entity.position)); assert.equal(server.log.deaths, 0);
}));

for (const version of VERSIONS) test(`${version}: trying it out: allowed`, { timeout: 60000 }, () => on({ version, rules: { allowFlight: true } }, async ({ server, bot, f }) => {
  await stands(bot); const r = await f.test(); assert.deepEqual(r.result, "yes", JSON.stringify([r, lines])); assert.equal(permit.plain(), "yes"); assert.deepEqual(server.log.hurt, []); assert.ok(bot.entity.onGround);
}));
test("trying it out: the game's own rule kicks after four seconds, and that is a no for a month", { timeout: 60000 }, () => on({ rules: {} }, async ({ server, bot, f }) => {
  await stands(bot); const r = await f.test(); assert.equal(r.result, "no", JSON.stringify([r, lines])); assert.equal(server.log.kicks.length, 1); assert.equal(permit.plain(), "no");
  assert.ok(permit.known().plain.until - Date.now() > 29 * 86400000); assert.ok(server.log.track.every(p => p[1] < 66.5), "never higher than a jump");
}));
test("trying it out: pulled back at once, one pull is enough", { timeout: 60000 }, () => on({ rules: { pull: true } }, async ({ server, bot, f }) => {
  await stands(bot); const r = await f.test(); assert.equal(r.result, "no", JSON.stringify([r, lines])); assert.equal(permit.plain(), "no"); assert.equal(server.log.pulls, 1); await until(() => bot.entity.onGround, 3000, "stands");
}));
test("trying it out: an anticheat's kick; a restart in the middle says nothing", { timeout: 60000 }, async () => {
  await on({ rules: { kick: "Unfair movement" } }, async ({ bot, f }) => { await stands(bot); assert.equal((await f.test()).result, "no"); assert.equal(permit.plain(), "no"); });
  await on({ rules: { kick: "Server is restarting" } }, async ({ bot, f }) => { await stands(bot); assert.equal((await f.test()).result, "later"); assert.equal(permit.plain(), "unknown"); });
});
test("not tried near home, with a roof over it, or when not asked to; /fly is never sent when flying is off", { timeout: 60000 }, async () => {
  await on({ homeAt: { x: 30, y: 65, z: 30 }, rules: { allowFlight: true } }, async ({ bot, f }) => { await stands(bot); assert.equal((await f.test()).result, "later"); assert.equal((await f.test({ anywhere: true })).result, "yes"); });
  await on({ blocks: () => [[60, 64, "stone"], [70, 70, "stone"]], rules: { allowFlight: true } }, async ({ bot, f }) => { await stands(bot); assert.equal((await f.test()).result, "later"); });
  await on({ rules: { allowFlight: true } }, async ({ server, bot, f }) => { permit.choose("try", [2]); await stands(bot); await f.askCommand(); await bot.pathfinder.goto(new goals.GoalNear(30, 65, 8, 1)); assert.equal(f.can(), false); assert.deepEqual(server.log.chat, []); assert.equal(server.log.flew < 6, true, "switched on for another bot only"); });
  await on({ choice: "off", rules: { fly: "yes" } }, async ({ server, bot, f }) => { await stands(bot); await f.askCommand(); await bot.pathfinder.goto(new goals.GoalNear(30, 65, 8, 1)); assert.deepEqual(server.log.chat, []); assert.equal(server.log.flew, 0); });
});

const HILLS = (x, z) => [[60, 64, "stone"], ...(x >= 24 && x <= 27 && z >= -20 && z <= 40 ? [[65, 76, "stone"]] : [])];
for (const version of VERSIONS) test(`${version}: a walk becomes a flight over a wall and ends where the walk would`, { timeout: 60000 }, () => on({ version, known: "yes", blocks: HILLS, rules: { allowFlight: true } }, async ({ server, bot, f }) => {
  await stands(bot); const t0 = Date.now();
  await bot.pathfinder.goto(new goals.GoalNear(45, 65, 12, 1)); const ms = Date.now() - t0;
  assert.ok(bot.entity.position.distanceTo(new Vec3(45.5, 65, 12.5)) < 2.5, String(bot.entity.position)); await until(() => bot.entity.onGround, 1000, "stands");
  await sleep(200); assert.equal(f.stats.flights, 1); assert.deepEqual(server.log.hurt, []); assert.deepEqual(server.log.kicks, []); assert.equal(server.log.insideBlock, 0); assert.ok(server.log.flew > 10); assert.ok(server.log.fastest < 0.75, `speed ${server.log.fastest * 20}`);
  if (process.env.VERBOSE) console.log("ms", ms, flight.planStats);
}));
test("off from the start; what was found out is kept without the server's address, and runs out", () => {
  const db = memory(); let t = 1000; permit._use({ db, address: () => ({ host: "test.invalid", port: 1 }), now: () => t });
  assert.equal(permit.choice(), "off"); assert.throws(() => permit.choose("always"));
  permit.choose("try"); permit.plainNo("pulled back"); assert.equal(permit.plain(), "no");
  const kept = db.prepare("").get("flight_servers").value; assert.ok(!/test|invalid/.test(kept), kept);
  permit._use({ db, address: () => ({ host: "other.invalid" }) }); assert.equal(permit.plain(), "unknown", "another server"); assert.equal(permit.choice(), "try");
  permit._use({ db, address: () => ({ host: "TEST.invalid", port: 1 }) }); assert.equal(permit.plain(), "no"); t += 8 * 86400000; assert.equal(permit.plain(), "unknown", "after a week it may be tried again");
  permit.choose("try", [3]); assert.equal(permit.includes(3), true); assert.equal(permit.includes(4), false); permit._use({ db }); assert.deepEqual(permit.only(), [3]); permit.choose("try"); assert.equal(permit.includes(4), true);
  permit._use({ now: () => Date.now() });
});
test("vanilla mode, or a server that says no: it walks", { timeout: 60000 }, async () => {
  for (const o of [{ mode: "vanilla", known: "yes" }, { known: "no" }, { choice: "permission", known: "yes" }]) await on({ ...o, rules: {} }, async ({ server, bot, f }) => { await stands(bot); await bot.pathfinder.goto(new goals.GoalNear(28, 65, 12, 1)); assert.equal(f.stats.flights, 0); assert.equal(server.log.flew < 6, true); assert.deepEqual(server.log.kicks, []); });
});
test("with the server's own permission it flies too, and landing never hurts", { timeout: 60000 }, () => on({ choice: "permission", blocks: HILLS, rules: { fly: "yes" } }, async ({ server, bot, f }) => {
  await stands(bot); await f.askCommand(); await bot.pathfinder.goto(new goals.GoalNear(45, 65, 12, 1)); await sleep(200);
  assert.equal(f.stats.flights, 1); assert.equal(server.player.flying, false, "it stopped flying"); assert.deepEqual(server.log.kicks, []); assert.deepEqual(server.log.hurt, []);
}));
test("flight taken away in the air: it comes down unhurt and walks on", { timeout: 60000 }, () => on({ choice: "permission", blocks: (x, z) => [[40, 44, "stone"], ...(x < 13 || x > 40 ? [[45, 64, "stone"]] : []), ...(z > 26 && z < 29 ? [[45, 64, "stone"]] : [])], size: 4, rules: { fly: "yes" } }, async ({ server, bot, f }) => {
  await stands(bot); await f.askCommand(); server.rules.fly = "no";
  const walk = bot.pathfinder.goto(new goals.GoalNear(50, 65, 12, 1)); walk.catch(() => {});
  await until(() => bot.entity.position.x > 20, 8000, "over the gap"); server.grant(false);
  await until(() => bot.entity.onGround, 15000, "down"); await sleep(300);
  assert.deepEqual(server.log.hurt, []); assert.deepEqual(server.log.kicks, []); assert.ok(bot.entity.position.y <= 66);
}));
test("pulled back on the way: it lands, walks the rest, and after three pulls nobody flies here", { timeout: 90000 }, () => on({ known: "yes", rules: { pull: true } }, async ({ server, bot, f }) => {
  await stands(bot); await bot.pathfinder.goto(new goals.GoalNear(34, 65, 12, 1)); assert.ok(bot.entity.position.x > 32); assert.ok(server.log.pulls >= 1 && server.log.pulls <= 3, `${server.log.pulls} pulls`); assert.ok(permit.speed("plain") < 10);
  const again = f.stats.flights; await bot.pathfinder.goto(new goals.GoalNear(8, 65, 12, 1)); assert.equal(f.stats.flights, again, "it walks for a while");
}));
test("stopping a walk in the air: the promise ends as always and the bot lands", { timeout: 60000 }, () => on({ known: "yes", rules: { allowFlight: true }, blocks: HILLS }, async ({ server, bot }) => {
  await stands(bot); const walk = bot.pathfinder.goto(new goals.GoalNear(45, 65, 12, 1));
  await until(() => bot.entity.position.y > 72, 8000, "high up"); assert.equal(bot.pathfinder.isMoving(), true); bot.pathfinder.setGoal(null);
  await assert.rejects(walk, e => e.name === "GoalChanged" && /goal was changed/i.test(e.message));
  await until(() => bot.entity.onGround, 10000, "down"); await sleep(200); assert.deepEqual(server.log.hurt, []); assert.equal(bot.pathfinder.isMoving(), false);
  const w2 = bot.pathfinder.goto(new goals.GoalNear(8, 65, 30, 1)); await sleep(700); bot.pathfinder.stop(); await assert.rejects(w2, e => /stopped/i.test(e.message)); await until(() => bot.entity.onGround, 10000, "down");
  const w3 = bot.pathfinder.goto(new goals.GoalNear(45, 65, 12, 1)); await sleep(900); const w4 = bot.pathfinder.goto(new goals.GoalNear(8, 65, 12, 1)); await assert.rejects(w3, /changed/); await w4; assert.ok(bot.entity.position.x < 11);
}));
test("it never lands where it couldn't walk off, nor flies over a zone", { timeout: 90000 }, async () => {
  // A closed box: the goal is inside, near enough from its roof. It must not end on the roof.
  await on({ known: "yes", rules: { allowFlight: true }, blocks: (x, z) => { const edge = Math.max(Math.abs(x - 40), Math.abs(z - 12)); return [[60, 64, "stone"], ...(edge === 3 ? [[65, 69, "stone"]] : []), ...(edge <= 3 ? [[70, 70, "stone"]] : [])]; } }, async ({ server, bot }) => {
    await stands(bot); bot.pathfinder.thinkTimeout = 1500; await bot.pathfinder.goto(new goals.GoalNear(40, 68, 12, 3)).catch(() => {}); await until(() => bot.entity.onGround, 8000, "stands"); await sleep(200);
    assert.ok(bot.entity.position.y < 66, "not on the roof: " + bot.entity.position); assert.deepEqual(server.log.hurt, []);
  });
  await on({ known: "yes", rules: { allowFlight: true } }, async ({ server, bot, f }) => {
    await stands(bot); const inZone = p => p.x >= 18 && p.x <= 24 && p.z >= -10 && p.z <= 30 && p.y >= 60 && p.y <= 70;
    bot.pathfinder.movements.exclusionAreasStep.push(b => b?.position && inZone(b.position) ? 60 : 0);
    await bot.pathfinder.goto(new goals.GoalNear(40, 65, 12, 1)); assert.equal(f.stats.flights, 1);
    assert.equal(server.log.track.some(([x, , z]) => x > 18.4 && x < 24.6 && z > -9.6 && z < 30.6), false, "round it, not over it");
  });
});
test("plain flying never crosses the void, only the server's own permission does; neither goes where no way leads back on foot", { timeout: 60000 }, async () => {
  const on2 = (x, z) => Math.abs(z - 8) <= 4 && (Math.abs(x - 8) <= 4 || Math.abs(x - 40) <= 4), bridge = (x, z) => (z >= 12 && z <= 30 && (Math.abs(x - 8) <= 1 || Math.abs(x - 40) <= 1)) || (z >= 28 && z <= 30 && x >= 8 && x <= 40);
  const joined = (x, z) => on2(x, z) || bridge(x, z) ? [[60, 64, "end_stone"]] : null, apart = (x, z) => on2(x, z) ? [[60, 64, "end_stone"]] : null, goal = new goals.GoalNear(40, 65, 8, 1);
  const overVoid = log => log.track.some(([x, , z]) => x > 16 && x < 34 && z < 26);
  await on({ ...END, blocks: joined, known: "yes", rules: { allowFlight: true } }, async ({ server, bot }) => { await stands(bot); await bot.pathfinder.goto(goal); assert.equal(overVoid(server.log), false); });
  await on({ ...END, blocks: joined, choice: "permission", rules: { fly: "yes" } }, async ({ server, bot, f }) => { await stands(bot); await f.askCommand(); await bot.pathfinder.goto(goal); assert.equal(overVoid(server.log), true); assert.ok(bot.entity.position.x > 37); });
  await on({ ...END, blocks: apart, choice: "permission", rules: { fly: "yes" } }, async ({ bot, f }) => { await stands(bot); await f.askCommand(); await assert.rejects(bot.pathfinder.goto(goal), /No path/); assert.ok(bot.entity.position.x < 13 && bot.entity.position.y === 65, "back where it came from"); });
});
test("a walk with no way at all: through the air there is one", { timeout: 60000 }, () => on({ known: "yes", rules: { allowFlight: true }, blocks: (x, z) => { const e = Math.max(Math.abs(x - 8), Math.abs(z - 8)); return [[60, 64, "stone"], ...(e === 3 ? [[65, 68, "stone"]] : [])]; } }, async ({ bot, f }) => {
  await stands(bot); await bot.pathfinder.goto(new goals.GoalNear(16, 65, 8, 1)); assert.equal(f.stats.flights, 1); assert.ok(bot.entity.position.x > 13);
}));
test("builders: fly to a spot, hold still there, and come down again", { timeout: 60000 }, () => on({ known: "yes", rules: { allowFlight: true } }, async ({ server, bot, f }) => {
  await stands(bot); assert.equal(flight.api.can(bot), true); const h = await flight.api.hover(bot, { x: 14, y: 75, z: 8 }); assert.equal(h.ok, true, h.why); const p = bot.entity.position.clone();
  await sleep(5000); assert.ok(bot.entity.position.distanceTo(p) < 0.01 && h.holding); assert.deepEqual(server.log.kicks, []);
  await h.release(); assert.ok(bot.entity.onGround || bot.entity.position.y < 65.1); await sleep(200); assert.deepEqual(server.log.hurt, []);
  const h2 = await flight.api.hover(bot, { x: 14, y: 75, z: 8 }); assert.ok(h2.ok); await bot.pathfinder.goto(new goals.GoalNear(8, 65, 20, 1)); assert.equal(h2.holding, false); assert.deepEqual(server.log.hurt, []);
}));
test("held by Combat & safety: no flying; and teleported while flying: it just stops", { timeout: 60000 }, () => on({ known: "yes", rules: { allowFlight: true }, blocks: HILLS }, async ({ server, bot, f }) => {
  await stands(bot); bot.torikHold = new Promise(() => {}); assert.equal(f.can(), false); bot.torikHold = null;
  const walk = bot.pathfinder.goto(new goals.GoalNear(45, 65, 12, 1)); walk.catch(() => {}); await until(() => bot.entity.position.y > 70, 8000, "up"); server.teleport({ x: -20.5, y: 65, z: -20.5 }); await sleep(300);
  await walk; assert.ok(bot.entity.position.x > 42); assert.equal(f.pilot.pulls, 0);
}));
test("back online in the air after the connection was lost: it comes down unhurt", { timeout: 60000 }, () => on({ known: "yes", rules: { allowFlight: true } }, async ({ server, bot, join }) => {
  await stands(bot); server.rejoin = { x: 8.5, y: 80, z: 8.5 }; bot.end(); await sleep(200); const b = await join(); await until(() => b.entity.onGround, 15000, "stands"); await sleep(200); assert.deepEqual(server.log.hurt, []);
}));

// ---- several bots ----
const field = () => [[60, 64, "grass_block"]];
const hit = (server, health, by = 0) => { const p = server.player; p.health = health; if (by !== null) p.c.write("damage_event", { entityId: 1, sourceTypeId: 0, sourceCauseId: by, sourceDirectId: by, sourcePosition: undefined }); p.c.write("update_health", { health, food: 20, foodSaturation: 5 }); };
const away = (bot, dx, dz = 0) => { const p = bot.entity.position; return bot.pathfinder.goto(new goals.GoalNear(Math.floor(p.x) + dx, 65, Math.floor(p.z) + dz, 1)); };
test("refused or switched off while bots are in the air: they come down at once and walk on", { timeout: 90000 }, async () => {
  for (const [what, stop] of [["a kick elsewhere", () => permit.plainNo("kicked while flying", true)], ["switched off", () => permit.choose("off")], ["other bots only", () => permit.choose("try", [])], ["a rest", () => permit.rest("a test")]]) {
    await on({ blocks: field, size: 8, known: "yes", rules: { allowFlight: true } }, async ({ server, bot, f }) => {
      await stands(bot); const walk = away(bot, 60); await until(() => f.pilot.flying, 8000, "it flies"); await sleep(700);
      const x = bot.entity.position.x; stop(); const t = Date.now();
      await until(() => !f.pilot.flying && bot.entity.onGround, 2500, what + ": it is down");
      assert.ok(bot.entity.position.x - x < 12, `${what}: ${bot.entity.position.x - x} blocks more in ${Date.now() - t} ms`); assert.ok(bot.entity.position.x < 60);
      await walk; assert.ok(Math.abs(bot.entity.position.x - 68) < 3, String(bot.entity.position)); assert.equal(f.stats.flights, 1); assert.deepEqual(server.log.hurt, []);
    });
  }
  await on({ blocks: field, known: "yes", rules: { allowFlight: true } }, async ({ bot, f }) => {
    await stands(bot); const h = await f.hover({ x: 12, y: 72, z: 12 }); assert.equal(h.ok, true, h.why); assert.equal(h.holding, true);
    permit.choose("off"); assert.equal(h.holding, false); await until(() => !f.pilot.flying && bot.entity.onGround, 3000, "a hovering bot comes down too");
  });
});
test("health lost on the way: twice within an hour, or one death, ends flying around for a day; a mob's hit doesn't count, and rescues go on", { timeout: 90000 }, async () => {
  const flying = async (bot, f) => { const w = away(bot, 40).catch(() => {}); await until(() => f.pilot.flying, 8000, "it flies"); await sleep(300); return w; };
  await on({ blocks: field, size: 8, known: "yes", rules: { allowFlight: true } }, async ({ server, bot, f, join }) => {
    await stands(bot); server.player.c.write("damage_event", { entityId: 1, sourceTypeId: 0, sourceCauseId: 0, sourceDirectId: 0, sourcePosition: undefined });
    hit(server, 18); await sleep(200); assert.deepEqual(lines, [], "on the ground it doesn't count");
    let w = await flying(bot, f); hit(server, 15, 7); await sleep(200); assert.deepEqual(lines, [], "a mob did it");
    hit(server, 17, null); await sleep(1100); hit(server, 14); await sleep(100); hit(server, 13); await sleep(200);
    assert.equal(lines.length, 1, "one loss, however many hearts"); assert.match(lines[0], /lost health/); assert.equal(permit.resting(), null); assert.equal(f.can(), false, "this one walks for a while");
    await w; bot.end(); await sleep(200);
    const b = await join(), g = flight.of(b); b.torikId = 2; await stands(b); w = await flying(b, g); hit(server, 9); await until(() => permit.resting(), 1000, "that was the second"); assert.equal(g.can(), false);
    await until(() => !g.pilot.flying, 2500, "it comes down"); assert.equal(permit.trips(1), false); assert.equal(permit.rescues(1), true); await w;
    permit.choose("try"); assert.equal(permit.resting(), null, "choosing again starts afresh");
  });
  await on({ blocks: field, size: 8, known: "yes", rules: { allowFlight: true } }, async ({ server, bot, f }) => { await stands(bot); await flying(bot, f); hit(server, 0); await until(() => permit.resting(), 1000, "a death"); assert.match(permit.resting().why, /died/); });
});
test("at home it walks: no trip that starts, ends or passes near it", { timeout: 90000 }, async () => {
  const run = (homeAt, dx, dz, spawn) => on({ blocks: field, size: 14, known: "yes", homeAt, ...(spawn ? { spawn } : {}), rules: { allowFlight: true } }, async ({ server, bot, f }) => {
    await stands(bot); await sleep(300); const p = bot.entity.position.clone(); await away(bot, dx, dz); assert.ok(Math.hypot(bot.entity.position.x - p.x - dx, bot.entity.position.z - p.z - dz) < 3); runs.push(f.stats.flights);
    for (const [x, y, z] of server.log.track) if (Math.hypot(x - homeAt.x, z - homeAt.z) < 99) assert.ok(y < 66.3, `in the air at home: ${x} ${y} ${z}`);
  }), runs = [];
  await run({ x: 30, y: 65, z: 8 }, 40, 0); await run({ x: 150, y: 65, z: 8 }, 60, 0); await run({ x: 38, y: 65, z: 104 }, 60, 0); await run({ x: 38, y: 65, z: 130 }, 60, 0);
  assert.deepEqual(runs, [0, 0, 0, 1]);
});
test("rescues and trips have a list each, and trips can have an end", { timeout: 60000 }, async () => {
  const db = memory(); let t = 1e12; permit._use({ db, address: () => ({ host: "test.invalid", port: 1 }), now: () => t });
  permit.choose("try", [3], { hours: 3 }); assert.deepEqual([permit.trips(3), permit.trips(4), permit.rescues(4), permit.over()], [true, false, true, false]);
  permit._use({ db, address: () => ({ host: "test.invalid", port: 1 }), now: () => t }); t += 3 * 3600000; assert.deepEqual([permit.trips(3), permit.rescues(3), permit.over()], [false, true, true]);
  permit.choose("try", [], { saves: [5] }); assert.deepEqual([permit.trips(5), permit.rescues(5), permit.rescues(3), permit.over()], [false, true, false, false]);
  permit.rest("why"); permit._use({ db, address: () => ({ host: "test.invalid", port: 1 }), now: () => t }); assert.equal(permit.resting().why, "why"); t += 86400000; assert.equal(permit.resting(), null);
  assert.throws(() => permit.choose("try", 3)); assert.throws(() => permit.choose("try", null, { hours: 0 })); permit._use({ now: () => Date.now() });
  await on({ ...END, known: "yes", rules: { allowFlight: true } }, async ({ bot, f }) => { permit.choose("try", []); await stands(bot); await sleep(200); assert.equal(f.can(), false); push(bot, 5.5, 0); await until(() => f.pilot.saved === 1, 15000, "saved, though it doesn't fly around"); });
  await on({ ...END, known: "yes", rules: { allowFlight: true } }, async ({ bot, f }) => { permit.choose("try", null, { saves: [] }); await stands(bot); await sleep(200); push(bot, 5.5, 0); await until(() => bot.entity.position.y < 0, 15000, "it falls"); assert.equal(f.pilot.flying, false); });
});
test("Combat's own rescue and this one take turns: in lava whoever came first, out of the void always this one", { timeout: 60000 }, async () => {
  let steers = true; const shared = globalThis.TorikBotShared ||= {}, had = shared.combat; shared.combat = { isSteering: () => steers };
  try {
    await on({ known: "yes", blocks: (x, z) => x >= 12 && x < 18 ? [[60, 61, "stone"], [62, 64, "lava"]] : [[60, 64, "stone"]], rules: { allowFlight: true } }, async ({ bot, f }) => { await stands(bot); await sleep(200); for (let i = 0; i < 5; i++) { push(bot, 1, 0); await sleep(60); } await until(() => bot.entity.isInLava, 5000, "in the lava"); await sleep(600); assert.equal(f.pilot.flying, false, "Combat is at it"); steers = false; await until(() => f.pilot.saved === 1, 8000, "then this one"); });
    steers = true; await on({ ...END, known: "yes", rules: { allowFlight: true } }, async ({ bot, f }) => { await stands(bot); await sleep(200); push(bot, 5.5, 0); await until(() => bot.torikFlying === true, 8000, "it says that it steers"); await until(() => f.pilot.saved === 1, 15000, "saved"); assert.equal(bot.torikFlying, false); });
  } finally { shared.combat = had; }
});
test("bots in several threads: a stop, pull-backs, lost health and a try of another thread count here too", { timeout: 60000 }, async () => {
  const bus = require("../src/threads/bus"), told = []; bus.start((kind, d) => { if (kind === "flight") told.push(d.what); });
  try {
    await on({ blocks: field, size: 8, known: "yes", rules: { allowFlight: true } }, async ({ server, bot, f }) => {
      await stands(bot); const w = away(bot, 60); w.catch(() => {}); await until(() => f.pilot.flying, 8000, "it flies"); await sleep(400);
      bus.hear("flight", { what: "testing", v: Date.now() + 5000 }); assert.equal((await f.test({ anywhere: true })).result, "busy"); bus.hear("flight", { what: "testing", v: 0 });
      bus.hear("flight", { what: "loss", v: { bot: "far away", at: Date.now() } }); hit(server, 15); await until(() => permit.resting(), 1000, "one there and one here"); assert.ok(told.includes("loss"));
      await until(() => !f.pilot.flying, 2500, "down"); await w; permit.choose("try");
    });
    await on({ blocks: field, size: 8, known: "yes", rules: { allowFlight: true } }, async ({ bot, f }) => {
      await stands(bot); const w = away(bot, 60); w.catch(() => {}); await until(() => f.pilot.flying, 8000, "it flies"); await sleep(300); bus.hear("flight", { what: "rest", v: Date.now() + 60000 });
      await until(() => !f.pilot.flying && bot.entity.onGround, 2500, "down"); assert.equal(f.can(), false); await w;
    });
    // The setting itself: another thread wrote it.
    const db = memory(), hooks = {}; db.onOtherWrite = (k, fn) => { hooks[k] = fn; }; await on({ blocks: field, size: 8, known: "yes", rules: { allowFlight: true } }, async ({ bot, f }) => {
      permit._use({ db }); permit.choose("try"); permit.plainYes("test"); await stands(bot); const w = away(bot, 60); w.catch(() => {}); await until(() => f.pilot.flying, 8000, "it flies"); await sleep(300);
      db.prepare("").run("flight", JSON.stringify({ choice: "off" })); hooks.flight(); await until(() => !f.pilot.flying && bot.entity.onGround, 2500, "down"); assert.equal(permit.choice(), "off"); await w;
    });
  } finally { bus.start(null); }
});

// ---- what went wrong live (2026-12-30) ----
const FAR = { ...END, size: 8, known: "yes" }, out = lines => lines.filter(l => !/^Flying: void at/.test(l));
test("nothing to stand on anywhere: it asks at once, /home where there is no /rtp, and a teleport at any moment counts as saved", { timeout: 90000 }, async () => {
  for (const [home, ms] of [[300, 1500], [2600, 5000]]) await on({ ...FAR, rules: { allowFlight: true, home } }, async ({ server, bot, f }) => {
    await stands(bot); await sleep(200); server.teleport({ x: 100.5, y: 70, z: 100.5 }); await until(() => f.pilot.flying, 8000, "flies"); const t = Date.now();
    await until(() => server.log.chat.includes("/home"), 1500, "/home"); await until(() => !f.pilot.saving, ms + 1500, "over"); assert.ok(Date.now() - t < ms + 1500);
    assert.equal(f.pilot.saved, 1); assert.match(out(lines).pop(), /held on in the air until a teleport/); assert.ok(!lines.some(l => /didn't save/.test(l))); await stands(bot); assert.equal(bot.entity.position.y, 65); assert.deepEqual(server.log.hurt, []); assert.equal(bot.torikSaving, false);
  });
  // The teleport comes while it is on its way back.
  await on({ ...FAR, rules: { allowFlight: true } }, async ({ server, bot, f }) => { await stands(bot); await sleep(200); push(bot, 50, 0); await until(() => f.pilot.flying, 8000, "flies"); await sleep(900); server.teleport({ x: 8.5, y: 65, z: 8.5 }); await until(() => !f.pilot.saving, 3000, "over"); assert.equal(f.pilot.saved, 1); assert.ok(!lines.some(l => /didn't save/.test(l)), lines.join()); });
});
test("over nothing, /rtp gets it out at once, also into another world, and it goes home from there; the log says where it was", { timeout: 120000 }, async () => {
  for (const newWorld of [false, true]) await on({ ...FAR, homeAt: { x: 8, y: 65, z: 8 }, blocks: (x, z) => platform(x, z) || (Math.abs(x + 110) <= 3 && Math.abs(z) <= 3 ? [[60, 64, "end_stone"]] : null), rules: { allowFlight: true, rtp: { x: -109.5, y: 65, z: 0.5, newWorld } } }, async ({ server, bot, f }) => {
    await stands(bot); await sleep(200); server.teleport({ x: 100.5, y: 70, z: 100.5 }); await until(() => f.pilot.flying, 8000, "flies"); assert.equal(bot.torikSaving, true); const t = Date.now();
    await until(() => !f.pilot.saving, 4000, "over"); assert.ok(Date.now() - t < 2500, `${Date.now() - t} ms in the air`); assert.deepEqual(server.log.chat, ["/rtp"]); assert.equal(f.pilot.saved, 1, lines.join()); await stands(bot);
    assert.ok(lines.some(l => /void at 100 6\d 100, fell from height 70; stood last at 8 65 8/.test(l)), lines.join("\n"));
    await until(() => bot.entity.position.distanceTo(new Vec3(8.5, 65, 8.5)) < 1, 8000, "home again"); assert.deepEqual(server.log.chat, ["/rtp", "/home"]); assert.deepEqual(server.log.hurt, []); assert.equal(server.log.deaths, 0);
  });
  // Its job takes over out there: nobody sends it home.
  await on({ ...FAR, homeAt: { x: 8, y: 65, z: 8 }, blocks: (x, z) => platform(x, z) || (Math.abs(x + 110) <= 9 && Math.abs(z) <= 9 ? [[60, 64, "end_stone"]] : null), rules: { allowFlight: true, rtp: { x: -109.5, y: 65, z: 0.5 } } }, async ({ server, bot, f }) => {
    await stands(bot); await sleep(200); server.teleport({ x: 100.5, y: 70, z: 100.5 }); await until(() => f.pilot.saved, 8000, "out"); await stands(bot); await bot.pathfinder.goto(new goals.GoalNear(-104, 65, 0, 1)); await sleep(5000); assert.deepEqual(server.log.chat, ["/rtp"]);
  });
});
test("no /rtp, and a /home that takes five seconds of standing still: the bot holds still, whoever presses keys", { timeout: 60000 }, () => on({ ...FAR, rules: { allowFlight: true, still: 5000 } }, async ({ server, bot, f }) => {
  await stands(bot); await sleep(200); server.teleport({ x: 100.5, y: 70, z: 100.5 }); await until(() => f.pilot.flying, 8000, "flies"); const keys = setInterval(() => { if (f.pilot.flying) { bot.setControlState("forward", true); bot.setControlState("jump", true); bot.look(Math.random() * 6, 0, true); } }, 70);
  try { await until(() => f.pilot.saved === 1, 9500, "home"); } finally { clearInterval(keys); bot.clearControlStates(); } assert.equal(server.log.calledOff || 0, 0); assert.deepEqual(server.log.chat, ["/rtp", "/home"]); await stands(bot); assert.equal(bot.entity.position.y, 65); assert.ok(lines.some(l => /the server said: Unknown command/.test(l)));
}));
test("below a floor, round a corner: back to where it stood last, though other ground is nearer", { timeout: 90000 }, async () => {
  for (const half of [6, 25]) await on({ world: "the_end", size: 5, known: "yes", blocks: (x, z) => Math.abs(x - 8) <= half && Math.abs(z - 8) <= half && !(x === 8 && z === 10) ? [[60, 64, "end_stone"]] : x === 8 && z === 20 + half ? [[50, 52, "end_stone"]] : null, rules: { allowFlight: true } }, async ({ server, bot, f }) => {
    await stands(bot); await sleep(200); bot.entity.position.z = 10.5; await sleep(500); bot.entity.position.y = Math.min(bot.entity.position.y, 57.5); bot.entity.position.z += half > 10 ? 6 : 4;
    await until(() => f.pilot.saved === 1, 8000, "saved"); assert.ok(bot.entity.position.distanceTo(new Vec3(8.5, 65, 8.5)) < 1.5, String(bot.entity.position)); assert.deepEqual(server.log.hurt, []);
  });
});
