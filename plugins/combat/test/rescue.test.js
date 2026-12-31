// A bot saves itself: with a real Mineflayer bot, whose body moves, sinks and swims like in the game.
const { live, Vec3 } = require("./alive");
const test = require("node:test");
const assert = require("node:assert");
const skip = live ? false : "needs the Gathering plugin's test server next to this plugin";
// What a bot had whose every protection was switched off by hand, before 2.2.0.
const OFF = { combat_bots: { 1: { ...require("../src/fields").DEFAULTS, fleeLow: false, fleeWatch: false, regear: false, storageArmor: false, auraDefend: false, noFall: true, rescue: undefined, rescueFight: undefined } } };
const pool = (depth, more = () => {}) => ({ spawn: new Vec3(8, 65, 8), build: b => { b.fill([2, 65 - depth, 2], [14, 64, 14], "water"); more(b); } });
const at = (w, x, y, z) => { const p = w.bot.entity.position; return Math.floor(p.x) === x && Math.floor(p.y) === y && Math.floor(p.z) === z; };
const free = w => { const p = w.log.pos; return w.get(Math.floor(p.x), Math.floor(p.y + 1.62), Math.floor(p.z)) === "air"; };
const run = (name, options, fn) => test(name, { skip, timeout: 90000 }, async () => {
  const w = await live({ settings: OFF, ...options });
  try { await fn(w); } catch (e) { e.message += `\nhealth ${w.log.health}, at ${w.log.pos}, hurt by ${[...new Set(w.s.hurt.map(h => h.type))]}\n${w.lines.slice(-12).join("\n")}`; throw e; } finally { w.end(); }
});

run("an idle bot in deep water comes up and gets out", pool(18), async w => {
  await w.until(30); assert.ok(!w.s.dead, "drowned"); assert.ok(free(w)); assert.strictEqual(w.s.hurt.length, 0);
  assert.strictEqual(w.bot.torikHold || null, null);
});
run("far from any shore it stays up", { size: 3, spawn: new Vec3(0, 65, 0), build: b => b.fill([-48, 50, -48], [63, 64, 63], "water") }, async w => {
  await w.until(35); assert.ok(!w.s.dead, "drowned"); assert.strictEqual(w.s.hurt.length, 0); assert.ok(w.log.pos.y > 62.5);
});
run("a job that left the bot sprinting: it doesn't swim lying flat with its face in the water", { size: 3, spawn: new Vec3(0, 65, 0), build: b => b.fill([-48, 50, -48], [63, 64, 63], "water") }, async w => {
  w.teleport(new Vec3(0, 56, 0)); w.s.air = 60; w.bot.setControlState("sprint", true); w.bot.setControlState("forward", true);
  await w.until(35); assert.ok(!w.s.dead, "drowned"); assert.ok(w.s.air > 280, `air ${w.s.air}`); assert.ok(w.log.health >= 16);
});
run("under a roof it finds the way round", pool(10, b => b.fill([4, 64, 4], [12, 64, 12], "oak_planks")), async w => {
  w.teleport(new Vec3(8, 56, 8)); await w.until(35); assert.ok(!w.s.dead, "drowned"); assert.ok(free(w)); assert.deepStrictEqual(w.log.broken, []);
});
run("shut in under water it digs up", { items: [[36, "iron_pickaxe"]], ...pool(10, b => b.fill([2, 64, 2], [14, 64, 14], "stone")) }, async w => {
  w.teleport(new Vec3(8, 56, 8)); await w.until(40); assert.ok(!w.s.dead, "drowned"); assert.ok(free(w)); assert.ok(w.log.broken.length > 0);
});
// One block wide, water six deep, and something on top.
const hole = lid => ({ rtp: new Vec3(30, 65, 30), build: b => { b.set(8, 48, 8, "stone"); b.fill([8, 49, 8], [8, 54, 8], "water"); b.set(8, 55, 8, lid); } });
const inHole = async (w, seconds, fn) => { w.teleport(new Vec3(8, 49, 8)); w.s.air = 220; await w.until(seconds, fn); };
for (const lid of ["sand", "stone_slab"]) run(`a flooded hole closed with ${lid}: it stands on a block of its own and digs`, { ...hole(lid), items: [[36, "iron_pickaxe"], [37, "cobblestone", 8]] }, async w => {
  await inHole(w, 25); assert.ok(!w.s.dead, "drowned"); assert.ok(free(w)); assert.ok(w.log.placed >= 1); assert.strictEqual(w.log.broken.length, 1); assert.ok(!w.log.chat.includes("/rtp")); assert.ok(w.log.health >= 14, `health ${w.log.health}`);
});
run("a flooded hole and nothing to dig out with in time: a command takes it out", { ...hole("stone") }, async w => {
  await inHole(w, 20, () => w.log.pos.y > 60); assert.ok(!w.s.dead); assert.ok(w.log.chat.includes("/rtp")); assert.ok(w.log.pos.y > 60);
});
run("a job that lets go of the keys doesn't sink it while it digs, and may again afterwards", { ...hole("stone"), items: [[36, "iron_pickaxe"]], rtp: null }, async w => {
  const t = setInterval(() => w.bot.clearControlStates(), 700); await inHole(w, 30, () => w.log.broken.length); let low = w.log.pos.y; clearInterval(t);
  assert.ok(!w.s.dead); assert.strictEqual(w.log.broken.length, 1); assert.ok(low > 52, `sank to ${low}`); await w.until(12, () => !w.bot.torikHold);
  w.bot.setControlState("forward", true); assert.ok(w.bot.controlState.forward); w.bot.clearControlStates(); assert.ok(!w.bot.controlState.forward);
});
// Under a roof with two pockets of air. What the bot takes for air in the near one is water to the server.
const pockets = b => { b.fill([2, 55, 2], [14, 66, 14], "stone"); b.fill([3, 56, 7], [13, 58, 9], "water"); for (const x of [5, 12]) b.fill([x, 59, 7], [x, 61, 9], "air"); };
const wrong = {}; for (let y = 59; y <= 61; y++) for (let z = 7; z <= 9; z++) wrong[`5,${y},${z}`] = "water";
for (const health of [20, 9]) run(`a place that only looks like air, health ${health}: it sees that its air doesn't rise and goes to another`, { build: pockets, ghosts: wrong }, async w => {
  w.teleport(new Vec3(6.5, 56, 8.5)); w.s.air = 150; w.log.health = health; w.client.write("update_health", { health, food: 18, foodSaturation: 0 });
  await w.until(25, () => w.s.air >= 299 && w.log.pos.x > 11 && !w.bot.torikHold); assert.ok(!w.s.dead, "drowned"); assert.ok(w.log.pos.x > 11, "still in the wrong place"); assert.ok(w.s.air >= 285, `air ${w.s.air}`);
});
// A flooded cave under rock: a chamber, a passage two high halfway up its wall, and air beyond a bend.
const cave = b => { b.fill([10, 50, 7], [12, 54, 9], "water"); b.fill([5, 52, 8], [9, 53, 8], "water"); b.fill([5, 52, 4], [5, 53, 7], "water"); b.fill([5, 54, 4], [5, 57, 4], "water"); b.fill([5, 58, 4], [5, 60, 4], "air"); };
const inCave = async (w, seconds, fn) => { w.teleport(new Vec3(11.5, 51, 8.5)); w.s.air = 220; await w.until(seconds, fn); };
run("a flooded cave under rock: through a passage two high and round a bend to the air", { build: cave }, async w => {
  await inCave(w, 14, () => free(w)); assert.ok(!w.s.dead); assert.ok(free(w), "still under water"); assert.strictEqual(w.log.health, 20); assert.strictEqual(w.log.broken.length, 0);
});
test("hundreds of made-up flooded caves with a ceiling: where there is a way to air, it finds it", { skip, timeout: 60000 }, async () => {
  const out = await new Promise((done, no) => require("node:child_process").execFile(process.execPath, [require.resolve("./caves"), require.resolve("../src/rescue"), "0", "300"], (e, text) => e ? no(e) : done(text)));
  const sum = JSON.parse(out.split("}")[0] + "}"); assert.ok(sum.reach > 100, out); assert.strictEqual(sum.dead, 0, out); assert.strictEqual(sum.err, 0, out);
});
for (const where of ["sea", "dry"]) test(`magma, ${where === "sea" ? "on a sea floor under bubbles that pull down" : "on dry ground"}: it gets off, a hundred times over`, { skip, timeout: 60000 }, async () => {
  const out = await new Promise((done, no) => require("node:child_process").execFile(process.execPath, [require.resolve("./caves"), require.resolve("../src/rescue"), "0", "100", where], (e, text) => e ? no(e) : done(text)));
  const sum = JSON.parse(out.split("}")[0] + "}"); assert.ok(sum.n > 90, out); assert.strictEqual(sum.dead, 0, out); assert.strictEqual(sum.err, 0, out);
});
run("on magma: it sneaks off", { build: b => b.fill([6, 64, 6], [11, 64, 11], "magma_block") }, async w => {
  await w.until(5, () => w.combat.isRescuing(1)); await w.until(15, () => !w.combat.isRescuing(1) && !w.bot.torikHold); await w.until(1); assert.ok(w.s.hurt.length >= 1 && w.s.hurt.length <= 4, `${w.s.hurt.length} hits`); const p = w.log.pos; assert.notStrictEqual(w.get(Math.floor(p.x), 64, Math.floor(p.z)), "magma_block"); assert.ok(!w.bot.controlState.sneak); assert.ok(!w.log.chat.length, w.log.chat.join());
});
run("magma between walls: it waits low, where it doesn't hurt, and digs to the side", { chat: () => {}, build: b => { b.fill([5, 60, 5], [11, 68, 11], "obsidian"); b.set(8, 64, 8, "magma_block"); b.fill([8, 65, 8], [8, 66, 8], "air"); b.fill([9, 65, 8], [9, 66, 8], "dirt"); b.fill([10, 65, 8], [11, 66, 8], "air"); } }, async w => {
  await w.until(15, () => w.log.pos.x > 9); assert.ok(w.log.pos.x > 9); assert.ok(w.s.hurt.length <= 4, `${w.s.hurt.length} hits`);
});
run("magma it can't get off: a command takes it out", { rtp: new Vec3(30, 65, 30), build: b => { b.fill([5, 60, 5], [11, 68, 11], "obsidian"); b.set(8, 64, 8, "magma_block"); b.fill([8, 65, 8], [8, 66, 8], "air"); } }, async w => {
  await w.until(15, () => w.log.pos.x > 25); assert.ok(!w.s.dead); assert.ok(w.log.pos.x > 25);
});
run("a way it can't get through: it tries another one", { build: b => { cave(b); b.fill([13, 52, 8], [16, 53, 8], "water"); b.fill([16, 54, 8], [16, 59, 8], "water"); b.fill([16, 60, 8], [16, 62, 8], "air"); }, ghosts: {} }, async w => {
  // The nearer passage is shut for the server's rules only: every step into it is put back.
  const shut = setInterval(() => { if (w.log.pos.x < 9.6) w.teleport(new Vec3(10.5, 52, 8.5)); }, 100); await inCave(w, 25, () => free(w)); clearInterval(shut);
  assert.ok(!w.s.dead); assert.ok(free(w), "still under water");
});
run("a flooded cave with no way out and nothing to dig with: a command, before it is dead", { rtp: new Vec3(30, 65, 30), build: b => b.fill([10, 50, 7], [12, 54, 9], "water") }, async w => {
  await inCave(w, 25, () => w.log.pos.y > 60); assert.ok(!w.s.dead); assert.ok(w.log.chat.includes("/rtp")); assert.ok(w.log.pos.y > 60);
});
run("the log says how a rescue ended", { ...pool(18) }, async w => {
  await w.until(12); assert.ok(w.lines.some(l => /saved itself: it was under water, after \d+ s, health \d+\/20/.test(l)), w.lines.join("\n"));
});
run("sand on its head: it steps out", {}, async w => {
  w.set(8, 66, 8, "sand"); await w.until(8); assert.ok(!w.s.dead); assert.ok(free(w)); assert.ok(w.log.health > 14, `health ${w.log.health}`);
});
run("walled in with a block on its head: it digs free", { items: [[36, "iron_pickaxe"]] }, async w => {
  for (const [x, z] of [[7, 8], [9, 8], [8, 7], [8, 9]]) for (const y of [65, 66, 67]) w.set(x, y, z, "stone");
  w.set(8, 66, 8, "stone"); w.set(8, 67, 8, "stone"); await w.until(15); assert.ok(!w.s.dead); assert.ok(free(w)); assert.ok(w.log.health > 8, `health ${w.log.health}`);
});
run("a block only the server knows about: it still gets out", { ghosts: { "8,66,8": "stone" } }, async w => {
  await w.until(10); assert.ok(!w.s.dead); assert.ok(w.log.health > 10, `health ${w.log.health}`); assert.ok(!at(w, 8, 65, 8));
});
run("fire: it steps out", { build: b => b.fill([7, 65, 7], [9, 65, 9], "fire") }, async w => {
  await w.until(14); assert.ok(!w.s.dead); assert.ok(w.log.health > 6, `health ${w.log.health}`); assert.strictEqual(w.get(Math.floor(w.log.pos.x), Math.floor(w.log.pos.y), Math.floor(w.log.pos.z)), "air");
});
run("burning with water close by: it goes in", { build: b => b.set(11, 64, 8, "water") }, async w => {
  w.s.fire = 300; await w.until(8); assert.ok(!w.s.dead); assert.strictEqual(w.s.fire, 0); assert.ok(w.log.health > 14, `health ${w.log.health}`);
});
run("lava: it climbs out", { build: b => { b.fill([7, 64, 7], [9, 64, 9], "lava"); b.fill([12, 64, 6], [12, 64, 10], "water"); } }, async w => {
  await w.until(10); assert.ok(!w.s.dead, "burnt"); assert.strictEqual(w.s.fire, 0);
});
const lava = b => { b.fill([7, 64, 7], [9, 64, 9], "lava"); }, buckets = { items: [[9, "water_bucket"], [10, "water_bucket"], [36, "iron_pickaxe"]] };
run("out of lava and still burning: it pours its water bucket and takes the water back", { ...buckets, build: lava }, async w => {
  await w.until(8); assert.ok(!w.s.dead, "burnt"); assert.strictEqual(w.s.poured, 1); assert.strictEqual(w.s.scooped, 1); assert.strictEqual(w.slots.filter(i => i?.name === "water_bucket").length, 2);
  assert.strictEqual(w.s.fire, 0); assert.ok(w.log.health >= 4, `health ${w.log.health}`);
});
run("the same again half a minute later, and every time it says so", { ...buckets, build: b => b.set(8, 64, 8, "lava") }, async w => {
  await w.until(10); assert.ok(!w.s.dead); w.health(20); w.teleport(new Vec3(8, 65, 8)); await w.until(10); assert.ok(!w.s.dead); assert.strictEqual(w.s.poured, 2); assert.strictEqual(w.s.scooped, 2);
  assert.strictEqual(w.lines.filter(l => /saving itself: in fire or on fire/.test(l)).length, 2); assert.strictEqual(w.lines.filter(l => /saved itself/.test(l)).length, 2);
});
run("burning with water further off: it runs there", { build: b => b.set(27, 64, 8, "water") }, async w => {
  w.s.fire = 300; w.damage("lava", 4); await w.until(9); assert.ok(!w.s.dead); assert.strictEqual(w.s.fire, 0); assert.ok(w.log.health >= 8, `health ${w.log.health}`);
});
run("burning with nothing to put it out: its job isn't held up", {}, async w => {
  w.s.fire = 300; let held = 0, n = 0; const t = setInterval(() => { n++; if (w.bot.torikHold) held++; }, 50); await w.until(8); clearInterval(t); assert.ok(held < n / 10, `${held} of ${n}`);
});
run("near home no water is poured", { ...buckets, settings: { combat_bots: { 1: { chosen: ["homeSpot"], homeSpot: { x: 8, y: 65, z: 8 } } } } }, async w => {
  w.s.fire = 200; await w.until(6); assert.strictEqual(w.s.poured, 0);
});
run("no way out of the lava: a command takes it out", { build: b => { b.fill([5, 60, 5], [11, 68, 11], "obsidian"); b.fill([8, 65, 8], [8, 66, 8], "lava"); }, home: new Vec3(30, 65, 30) }, async w => {
  await w.until(4); assert.ok(w.log.chat.includes("/home")); assert.ok(w.log.pos.x > 20);
});
run("a zombie: with a sword it hits back", { items: [[36, "iron_sword"]] }, async w => {
  const z = w.s.spawnMob("zombie", 12, 65, 8); await w.until(20, () => z.gone); assert.ok(z.gone, "still there"); assert.ok(!w.s.dead); assert.ok(w.log.health >= 11, `health ${w.log.health}`);
});
run("a zombie: without a weapon it gets away", {}, async w => {
  w.s.spawnMob("zombie", 12, 65, 8); await w.until(25); assert.ok(!w.s.dead, "killed"); 
});
run("endermen are left alone", { items: [[36, "iron_sword"]] }, async w => {
  const e = w.s.spawnMob("enderman", 9, 65, 9); e.angry = false; const z = w.s.spawnMob("zombie", 10, 65, 8); await w.until(15, () => z.gone);
  assert.ok(z.gone); assert.strictEqual(e.struck, 0);
});
const far = new Vec3(30, 65, 30);
run("an enderman: it leaves by command after the first hit and never hits back", { rtp: far, items: [[36, "iron_sword"]] }, async w => {
  w.s.spawnMob("enderman", 10, 65, 8, { hp: 1000, power: 8 }); await w.until(15, () => w.log.pos.x > 25);
  assert.ok(!w.s.dead); assert.ok(w.log.chat.includes("/rtp")); assert.strictEqual(w.s.hurt.length, 1); assert.strictEqual(w.s.mobs[0].struck, 0); assert.ok(w.lines.some(l => /leaving by command/.test(l)), w.lines.join("\n"));
});
const crew = { rtp: far, items: [[36, "netherite_sword"]], jobs: { building: { has: () => true } }, settings: { combat_bots: { 1: { ...OFF.combat_bots[1], killAura: true, auraHostile: true, auraNeutral: true, auraHitBack: true, auraDefend: true } } } };
run("Kill Aura on for a builder: an enderman isn't hit, not even an angry one or by a sweep, and the bot leaves", crew, async w => {
  const calm = w.s.spawnMob("enderman", 9, 65, 9); calm.angry = false; const z = w.s.spawnMob("zombie", 10, 65, 8); await w.until(15, () => z.gone);
  assert.ok(z.gone); assert.strictEqual(calm.struck, 0); assert.ok(!w.log.chat.includes("/rtp"));
  w.s.spawnMob("enderman", 11, 65, 8, { hp: 1000, power: 8 }); await w.until(10, () => w.log.pos.x > 25);
  assert.ok(!w.s.dead); assert.ok(w.log.chat.includes("/rtp")); assert.ok(w.s.mobs.every(m => m.name !== "enderman" || !m.struck));
});
run("a mob farm does hit endermen", crew, async w => {
  w.shared.combat.setOverride(1, "mobfarm", { killAura: true, auraNeutral: true }); const e = w.s.spawnMob("enderman", 10, 65, 8, { power: 1 }); await w.until(10, () => e.gone); assert.ok(e.gone);
});
run("Kill Aura on: it still leaves a fight it would lose", crew, async w => {
  const z = w.s.spawnMob("zombie", 10, 65, 8, { hp: 1000, power: 9 }); await w.until(15, () => w.log.pos.x > 25); assert.ok(!w.s.dead); assert.ok(z.struck > 0 || w.log.health < 20); assert.ok(w.log.chat.includes("/rtp"));
});
// A mob that looks like a player, the way the bot sees one.
const FAKE = { username: "\u00a7k\u00a74\u00a7r\u00a7l", uuid: "00000000-0000-2000-8000-000000000009" };
const player = async (w, x, z, who, o) => { const m = w.s.spawnMob("zombie", x, 65, z, o); await w.until(3, () => w.bot.entities[m.id]); Object.assign(w.bot.entities[m.id], { type: "player", name: "player" }, who); return m; };
const trip = { rtp: far, jobs: { building: { has: () => true } } };
run("a mob that looks like a player: it leaves at the first hit, heals and goes on with its trip there", { ...trip, home: new Vec3(3, 65, 3), settings: { ...OFF, combat_bots: { 1: { ...OFF.combat_bots[1], homeSpot: { x: 900, y: 65, z: 900 } } } } }, async w => {
  await player(w, 10, 8, FAKE, { hp: 1000, power: 4 }); await w.until(15, () => w.log.pos.x > 25); assert.strictEqual(w.s.hurt.length, 1); assert.ok(w.log.chat.includes("/rtp"));
  await w.sleep(1500); w.health(20); await w.until(8, () => !w.bot.torikHold); assert.ok(!w.bot.torikHold); assert.ok(!w.log.chat.includes("/home")); assert.ok(w.lines.some(l => /its trip goes on from here/.test(l)), w.lines.join("\n"));
});
run("near home a mob that looks like a player makes it run away as well", { rtp: new Vec3(40, 65, 40), settings: { combat_bots: { 1: { chosen: ["homeSpot", "homeRadius", "storageArmor"], homeSpot: { x: 8, y: 65, z: 8 }, homeRadius: 12, storageArmor: false } } }, home: new Vec3(3, 65, 3) }, async w => {
  await player(w, 10, 8, FAKE, { hp: 1000, power: 3 }); await w.until(12, () => w.log.pos.x > 25); assert.ok(!w.s.dead); assert.ok(w.log.chat.includes("/rtp")); assert.ok(w.lines.some(l => /Running away: a .* is \d+ blocks away/.test(l)), w.lines.join("\n"));
});
run("a real player who hits it, or walks by, is no such mob", { ...trip, settings: { ...OFF, combat_bots: { 1: { ...OFF.combat_bots[1], fleeMobs: ["warden"] } } } }, async w => {
  const m = await player(w, 10, 8, { username: "Some_Player1", uuid: "00000000-0000-4000-8000-000000000009" }, { hp: 1000, power: 1 }); await w.until(5, () => w.s.hurt.length >= 4); m.angry = false; assert.ok(w.s.hurt.length >= 2); assert.ok(!w.log.chat.includes("/rtp"));
});
run("a trusted player never makes it leave at half its health", trip, async w => {
  w.health(9.5); await w.sleep(200); await player(w, 10, 8, { username: "tester", uuid: "00000000-0000-4000-8000-000000000009" }, { hp: 1000, power: 1 }); await w.until(3, () => w.s.hurt.length >= 2); assert.ok(w.s.hurt.length); assert.ok(!w.log.chat.includes("/rtp"));
});
run("on a trip it leaves below half its health, however slowly it went down", { ...trip, items: [[36, "iron_sword"]] }, async w => {
  const t = setInterval(() => { if (w.log.pos.x < 25) w.damage("mob_attack", 1.5); }, 1600); await w.until(25, () => w.log.pos.x > 25); clearInterval(t); assert.ok(!w.s.dead); assert.ok(w.log.health >= 8, `health ${w.log.health}`); assert.ok(w.log.chat.includes("/rtp"));
});
for (const [what, build] of [["a small island", b => b.fill([4, 64, 4], [12, 64, 12], "stone")], ["a bridge", b => { b.fill([7, 64, 7], [9, 64, 9], "stone"); b.fill([-14, 64, 8], [6, 64, 8], "stone"); b.fill([-24, 64, 4], [-15, 64, 12], "stone"); }]])
  run(`over the void, on ${what}, with no command that works: it runs but never off the edge`, { jobs: trip.jobs, build: b => { b.fill([-40, 40, -30], [40, 64, 40], "air"); build(b); } }, async w => {
    await player(w, 9, 9, FAKE, { hp: 1000, power: 1, speed: 0.15 }); const from = w.log.pos.clone(); let low = 99, away = 0; await w.until(16, () => { low = Math.min(low, w.log.pos.y); away = Math.max(away, w.log.pos.distanceTo(from)); return low < 63; });
    assert.ok(low >= 64.9, `down to ${low}`); assert.ok(away > 2, `only ${away} away`);
  });
run("a mob far too strong: it leaves by command after the first hit", { rtp: far, items: [[36, "iron_sword"]] }, async w => {
  w.s.spawnMob("zombie", 10, 65, 8, { hp: 1000, power: 9 }); await w.until(15, () => w.log.pos.x > 25);
  assert.ok(!w.s.dead); assert.ok(w.log.chat.includes("/rtp")); assert.strictEqual(w.s.hurt.length, 1);
});
run("withering: it leaves at half health", { rtp: far }, async w => {
  const t = setInterval(() => { if (w.log.pos.x < 25) w.damage("wither", 1); }, 600); await w.until(15, () => w.log.pos.x > 25); clearInterval(t);
  assert.ok(!w.s.dead); assert.ok(w.log.chat.includes("/rtp")); assert.ok(w.log.health >= 9, `health ${w.log.health}`);
});
run("left by command and out in deep water: it comes up there", { rtp: new Vec3(30, 56, 30), build: b => b.fill([26, 55, 26], [34, 64, 34], "water") }, async w => {
  w.s.spawnMob("enderman", 10, 65, 8, { power: 7 }); await w.until(15, () => w.log.pos.x > 25); w.s.mobs[0].angry = false;
  await w.until(20); assert.ok(!w.s.dead, "drowned"); assert.ok(free(w)); assert.ok(!w.s.hurt.some(h => h.type === "drown"));
});
run("where no command works it runs instead of waiting for one", {}, async w => {
  w.s.spawnMob("enderman", 10, 65, 8, { power: 4 }); await w.until(12); assert.ok(!w.s.dead, "killed"); assert.ok(w.log.chat.includes("/rtp"));
});
run("a death says what hurt the bot, and that it had looked an enderman in the eye", {}, async w => {
  const e = w.s.spawnMob("enderman", 10, 65, 8, { power: 30 }), k = w.bot.registry.entitiesByName.enderman.metadataKeys.indexOf("stared_at");
  w.bot.entities[e.id] ? 0 : await w.until(2, () => w.bot.entities[e.id]); if (w.bot.entities[e.id]) w.bot.entities[e.id].metadata[k] = true;
  await w.until(8); await w.sleep(300); assert.ok(w.lines.some(l => /the bot died at .*hurt by mob attack by an? .*nderman.*looked in the eye \(-20\)/.test(l)), w.lines.join("\n"));
});
run("while the flight code moves the bot, the rescue keeps out of it", { ...pool(18) }, async w => {
  w.bot.torikFlying = true; await w.until(6); assert.strictEqual(w.combat.isRescuing(1), false); w.bot.torikFlying = false;
  await w.until(6, () => w.combat.isSteering(1)); assert.ok(w.combat.isSteering(1)); w.bot.torikFlying = true; await w.until(1);
  assert.strictEqual(w.combat.isSteering(1), false); assert.strictEqual(w.bot.controlState.jump, false);
});
run("a hard fall or a weak mob: no command", { rtp: far, items: [[36, "iron_sword"]] }, async w => {
  w.damage("fall", 6); await w.until(1); w.s.spawnMob("zombie", 11, 65, 8, { power: 2 }); await w.until(8); assert.ok(!w.s.dead); assert.ok(!w.log.chat.includes("/rtp"));
});
run("the job it was at waits meanwhile, and goes on", { ...pool(18), jobs: { gathering: { has: () => true } } }, async w => {
  let held = false; const watch = setInterval(() => { held ||= !!w.bot.torikHold; }, 20);
  await w.until(30); clearInterval(watch); assert.ok(held); assert.ok(!w.s.dead); assert.strictEqual(w.bot.torikHold || null, null);
});
run("switched off, it does nothing", { ...pool(18), settings: { combat_bots: { 1: { chosen: ["rescue"], rescue: false } } } }, async w => {
  await w.until(12); assert.ok(w.log.pos.y < 58, `at ${w.log.pos.y}`);
});
run("mobs with a level over their head are fought too", { items: [[36, "iron_sword"]] }, async w => {
  const z = w.s.spawnMob("zombie", 12, 65, 8); w.client.write("entity_metadata", { entityId: z.id, metadata: [{ key: 2, type: "optional_component", value: { type: "string", value: "Lv 6 Zombie" } }] });
  await w.until(20, () => z.gone); assert.ok(z.gone); assert.ok(!w.s.dead);
});
run("a mob on the head of a bot at its base isn't fought", { items: [[36, "iron_sword"]], settings: { combat_bots: { 1: { chosen: ["homeSpot"], homeSpot: { x: 8, y: 65, z: 8 } } } } }, async w => {
  const z = w.s.spawnMob("zombie", 12, 65, 8); await w.until(6); assert.strictEqual(z.struck, 0);
});
run("near home it gets out of a block without digging", { settings: { combat_bots: { 1: { chosen: ["homeSpot", "fleeLow"], fleeLow: false, homeSpot: { x: 8, y: 65, z: 8 } } } }, home: new Vec3(3, 65, 3) }, async w => {
  for (const [x, z] of [[7, 8], [9, 8], [8, 7], [8, 9]]) for (const y of [65, 66, 67]) w.set(x, y, z, "stone");
  w.set(8, 66, 8, "stone"); await w.until(8); assert.ok(!w.s.dead); assert.deepStrictEqual(w.log.broken, []); assert.ok(w.log.chat.includes("/home")); assert.ok(free(w));
});
const buried = (w, x, z) => { for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const y of [65, 66, 67]) w.set(x + a, y, z + b, "stone"); w.set(x, 66, z, "sand"); w.set(x, 67, z, "sand"); };
const base = { homeSpot: { x: 8, y: 65, z: 8 } }, tool = { items: [[36, "iron_shovel"], [37, "iron_pickaxe"]] };
run("near home not even sand is dug: /home takes it out", { ...tool, settings: { combat_bots: { 1: { chosen: ["homeSpot"], ...base } } }, home: new Vec3(3, 65, 3) }, async w => {
  buried(w, 8, 8); await w.until(10); assert.ok(!w.s.dead); assert.ok(free(w)); assert.deepStrictEqual(w.log.broken, []); assert.ok(w.log.chat.includes("/home"));
});
run("buried at the home spot itself, with the safe zone switched off: /spawn, and then home again", { ...tool, settings: { combat_bots: { 1: { chosen: ["homeSpot", "homeSafe", "homeRadius"], ...base, homeSafe: false, homeRadius: 20 } } }, home: new Vec3(8, 65, 8) }, async w => {
  w.client.on("chat_command", p => { if (p.command === "spawn") { buried.done = true; w.set(8, 66, 8, "air"); w.set(8, 67, 8, "air"); w.teleport(new Vec3(40, 65, 40)); } });
  buried(w, 8, 8); await w.until(40, () => buried.done && w.log.pos.x < 20); assert.ok(!w.s.dead); assert.deepStrictEqual(w.log.broken, []);
  assert.deepStrictEqual([...new Set(w.log.chat)], ["/home", "/spawn"]); assert.ok(w.log.pos.x < 20, "it went home again");
});
run("a bot with a home of its own doesn't dig at the main base either", { ...tool, settings: { ...OFF, inventory_drop_config: base }, home: new Vec3(3, 65, 3) }, async w => {
  w.bot.torikHome = () => ({ x: 9000, y: 65, z: 9000 }); buried(w, 8, 8); await w.until(10); assert.ok(!w.s.dead); assert.deepStrictEqual(w.log.broken, []); assert.ok(free(w));
});
run("shut in under water near home: no digging", { ...tool, ...pool(10, b => b.fill([2, 64, 2], [14, 64, 14], "stone")), settings: { combat_bots: { 1: { chosen: ["homeSpot"], ...base } } }, home: new Vec3(20, 65, 8) }, async w => {
  w.teleport(new Vec3(8, 56, 8)); await w.until(12); assert.ok(!w.s.dead); assert.deepStrictEqual(w.log.broken, []); assert.ok(free(w));
});
run("a server that doesn't say what hurts: the bot looks for itself", { quietDamage: true }, async w => {
  w.set(8, 66, 8, "gravel"); await w.until(8); assert.ok(free(w)); assert.ok(w.log.health > 14, `health ${w.log.health}`);
});
