const { createWorld, item, wait } = require("./rig");
const test = require("node:test");
const assert = require("node:assert");
const FAR = [5000.5, 64, 5000.5];
const home = { x: 10, y: 64, z: 10 };
const start = (config, bot = {}, world = {}) => { const w = createWorld({ ...world, settings: { combat_bots: { 7: { homeSpot: home, ...config } }, ...world.settings } }); return { w, bot: w.connect({ at: FAR, ...bot }) }; };

test("Kill Aura takes the best sword and hits only what it may, once per cooldown", async () => {
  const { w, bot } = start({ killAura: true }, { items: [item("wooden_sword"), item("diamond_sword")] });
  bot.spawnMob("villager", 5001.9, 64, 5000.5); const z = bot.spawnMob("zombie", 5000.5, 64, 5003.5); bot.spawnMob("skeleton", 5009.5, 64, 5000.5);
  await wait(4000);
  assert.ok(bot.attacks.length >= 4 && bot.attacks.length <= 7, `${bot.attacks.length} hits`);
  assert.ok(bot.attacks.every(a => a.e === z && a.held === "diamond_sword"));
  for (let i = 1; i < bot.attacks.length; i++) assert.ok(bot.attacks[i].t - bot.attacks[i - 1].t >= 400);
  assert.strictEqual(w.combat.isFighting(7), true);
  bot.remove(z); await wait(3000);
  assert.strictEqual(w.combat.isFighting(7), false);
  assert.strictEqual(bot.heldItem.name, "wooden_sword", "the hand is as it was before the fight");
  w.close();
});
test("gliding with an elytra: no hits, which would turn its head, and NoFall doesn't say it stands on the ground", async () => {
  const { w, bot } = start({ killAura: true, noFall: true, noFallMode: "packet" }, { items: [item("diamond_sword")] }); bot.spawnMob("zombie", 5000.5, 64, 5003); bot.entity.elytraFlying = true;
  await wait(3000); assert.strictEqual(bot.attacks.length, 0); assert.strictEqual((await w.overview(7)).live.aura, "waiting: gliding"); assert.strictEqual(w.combat.knowsWings, true);
  bot.entity.elytraFlying = false; await wait(3000); assert.ok(bot.attacks.length >= 2); w.close();
});
test("a full-charge hit when nobody protected is near, a gentle one beside a villager", async () => {
  for (const [beside, least, most] of [[false, 625, 800], [true, 400, 590]]) {
    const { w, bot } = start({ killAura: true, auraDefend: false }, { items: [item("diamond_sword")] });
    bot.spawnMob("zombie", 5000.5, 64, 5002.5); if (beside) bot.spawnMob("villager", 5001.5, 64, 5002.5);
    await wait(4000);
    const gaps = bot.attacks.slice(1).map((a, i) => a.t - bot.attacks[i].t);
    assert.ok(gaps.length > 2 && gaps.every(g => g >= least && g <= most), `${beside}: ${gaps}`);
    assert.ok(!bot.attacks.some(a => a.name === "villager"));
    if (beside) assert.ok(bot.swings > 0, "the first charge goes into the air");
    w.close();
  }
});
test("no-sweep override with an only-list: the armadillo beside the silverfish is never hit", async () => {
  const { w, bot } = start({ killAura: false }, { items: [item("diamond_sword")] });
  bot.spawnMob("silverfish", 5000.5, 64, 5002.5); bot.spawnMob("armadillo", 5001.3, 64, 5002.5); bot.spawnMob("zombie", 5000.5, 64, 4998.5);
  w.combat.setOverride(7, "xpfarm", { killAura: true, auraOnly: ["silverfish"], auraNoSweep: true });
  await wait(3000);
  assert.ok(bot.attacks.length > 3 && bot.attacks.every(a => a.name === "silverfish"));
  const gap = bot.attacks[2].t - bot.attacks[1].t; assert.ok(gap >= 400 && gap < 562, `${gap} ms: under 90% charge`);
  w.combat.clearOverride(7, "xpfarm"); const n = bot.attacks.length; await wait(2000);
  assert.strictEqual(bot.attacks.length, n);
  w.close();
});
test("sword mode keeps the sword with XP Boost; otherwise damage per second decides", async () => {
  const items = require("../src/items"), { registry } = require("./rig");
  const { w, bot } = start({ killAura: true }, { items: [item("netherite_axe"), item("netherite_sword", { sharpness: 12 }), item("diamond_sword", { sharpness: 7, xp: 5 })] });
  w.combat.setOverride(7, "xpfarm", { killAura: true, auraWeapon: "sword" });
  bot.spawnMob("zombie", 5000.5, 64, 5002.5); await wait(1500);
  assert.strictEqual(bot.heldItem.name, "diamond_sword");
  assert.strictEqual((await w.overview(7)).live.aura, "hitting zombie");
  const s = i => items.weaponScore(i, registry);
  assert.ok(s(item("diamond_sword", { sharpness: 5 })) > s(item("diamond_axe")));
  assert.ok(s(item("diamond_sword")) > s(item("iron_axe")) && s(item("iron_pickaxe")) === 0);
  w.close();
});
test("a refused weapon swap is said, and it hits with what it holds", async () => {
  const { w, bot } = start({ killAura: true }, {});
  bot.inventory.updateSlot(20, item("iron_axe")); bot.refuse = (what, d) => what === "click" && d.mode === 2;
  bot.spawnMob("zombie", 5000.5, 64, 5002.5); await wait(6000);
  assert.ok(w.logged(/couldn't hold iron_axe/).length); assert.ok(bot.attacks.length > 3);
  w.close();
});
test("25 hits with a weapon that don't kill: leave it alone for 2 minutes", async () => {
  const { w, bot } = start({ killAura: true, auraDefend: false }, { items: [item("diamond_sword")] });
  const z = bot.spawnMob("zombie", 5000.5, 64, 5002.5); await wait(60000);
  assert.strictEqual(bot.attacks.length, 25); assert.ok(w.logged(/25 hits on the zombie/).length);
  bot.spawnMob("husk", 5000.5, 64, 4998.5, { hp: 3 }); await wait(5000);
  assert.strictEqual(w.combat.stats(7).kills, 1);
  await wait(80000); assert.ok(bot.attacks.filter(a => a.e === z).length > 25);
  w.close();
});
test("walls: hits through one only from close by", async () => {
  const { w, bot } = start({ killAura: true, auraDefend: false }, { items: [item("diamond_sword")] });
  for (const y of [64, 65, 66]) for (let x = 4997; x < 5004; x++) w.setBlock(x, y, 5002, "stone");
  bot.spawnMob("zombie", 5000.5, 64, 5004.5); await wait(2000); assert.strictEqual(bot.attacks.length, 0);
  bot.spawnMob("husk", 5000.5, 64, 5003.3); await wait(2000); assert.ok(bot.attacks.length && bot.attacks.every(a => a.name === "husk"));
  w.close();
});
test("it waits while eating, and while a chest is open", async () => {
  const { w, bot } = start({ killAura: true }, { items: [item("diamond_sword")] });
  let eating = true; w.shared.autoeat = { isEating: () => eating };
  bot.spawnMob("zombie", 5000.5, 64, 5002.5); await wait(2000); assert.strictEqual(bot.attacks.length, 0);
  assert.strictEqual(w.combat.stats(7).aura, "waiting: eating");
  eating = false; await wait(2000); assert.ok(bot.attacks.length); w.close();
});
test("Defend walks up to a hostile mob, not a creeper, and gives up when it can't get closer", async () => {
  const { w, bot } = start({ killAura: true }, { items: [item("diamond_sword")] });
  const c = bot.spawnMob("creeper", 5006.5, 64, 5000.5); await wait(1500);
  assert.strictEqual(bot.pathfinder.goal, null); bot.remove(c);
  const z = bot.spawnMob("zombie", 5007.5, 64, 5000.5); await wait(1500);
  assert.strictEqual(bot.pathfinder.goal?.constructor.name, "GoalFollow"); assert.ok(bot.pathfinder.dynamic); assert.ok(w.combat.isFighting(7));
  assert.strictEqual(w.combat.stats(7).chasing, "zombie");
  bot.remove(z); await wait(500); assert.strictEqual(bot.pathfinder.goal, null);
  bot.spawnMob("zombie", 5007.5, 64, 5000.5); await wait(9000);
  assert.strictEqual(bot.pathfinder.goal, null); assert.strictEqual(w.combat.isFighting(7), false); assert.ok(w.logged(/couldn't get to the zombie/).length);
  w.close();
});
test("Defend never clears a job's own walk", async () => {
  const { w, bot } = start({ killAura: true }, {});
  const { goals } = require("./rig"), job = new goals.GoalNear(1, 2, 3, 1);
  const z = bot.spawnMob("zombie", 5007.5, 64, 5000.5); await wait(1500);
  bot.pathfinder.setGoal(job); bot.remove(z); await wait(1000);
  assert.strictEqual(bot.pathfinder.goal, job); w.close();
});
test("Player escape: once per cooldown, never from trusted players or own bots", async () => {
  const { w, bot } = start({ escapePlayers: true }, {}, { trusted: ["Friend"] });
  w.connect({ id: 8, username: "Helper", at: [9000.5, 64, 0.5] });
  bot.spawnPlayer("friend", 5010, 64, 5000); bot.spawnPlayer("Helper", 5012, 64, 5000); bot.spawnPlayer("Ghost", 5012, 64, 5000, 3);
  await wait(3000); assert.deepStrictEqual(bot.chats, []);
  bot.teleportsWork = () => false; bot.spawnPlayer("Stranger", 5040.5, 64, 5000.5);
  await wait(300); assert.deepStrictEqual(bot.chats, ["/rtp"]); assert.ok(w.combat.isEscaping(7));
  assert.match(w.told(/spotted/)[0].text, /Stranger spotted 40 blocks away/);
  await wait(15000); assert.strictEqual(bot.chats.length, 1); await wait(6000); assert.strictEqual(bot.chats.length, 2);
  w.close();
});
test("safe at home: the fighting and flying features pause there, and other plugins still win", async () => {
  const { w, bot } = start({ killAura: true, escapePlayers: true, flight: true, noFall: true, autoTotem: true }, { at: [20.5, 64, 10.5], items: [item("diamond_sword")], offhand: null });
  const z = bot.spawnMob("zombie", 20.5, 64, 12.5); bot.spawnPlayer("Stranger", 30.5, 64, 10.5);
  await wait(3000);
  assert.strictEqual(bot.attacks.length, 0); assert.deepStrictEqual(bot.chats, []); assert.strictEqual(bot.physics.gravity, 0.08); assert.strictEqual(w.combat.isNearHome(7), true);
  w.combat.setOverride(7, "mobfarm", { killAura: true }); await wait(2000); assert.ok(bot.attacks.length);
  assert.deepStrictEqual(w.combat.forced(7), { by: ["mobfarm"], killAura: true });
  w.combat.clearOverride(7, "mobfarm"); const n = bot.attacks.length; await wait(2000); assert.strictEqual(bot.attacks.length, n);
  bot.remove(z); bot.jump(new (require("vec3").Vec3)(...FAR)); await wait(1000);
  assert.strictEqual(w.combat.isNearHome(7), false); assert.strictEqual(bot.physics.gravity, 0); assert.ok(w.told(/safety features back on/).length);
  w.close();
});
test("overrides: the plugin that came last decides, and unknown fields are ignored", async () => {
  const { w } = start({}, {});
  w.combat.setOverride(7, "a", { killAura: true, auraRange: 3, homeRadius: 9 }); w.combat.setOverride(7, "b", { killAura: false });
  let b = await w.overview(7); assert.deepStrictEqual(b.forced, { killAura: false, auraRange: 3, by: ["a", "b"] });
  w.combat.clearOverride(7, "b"); assert.strictEqual(w.combat.forced(7).killAura, true);
  w.combat.clearOverride(7, "a"); b = await w.overview(7); assert.strictEqual(b.forced, null); assert.deepStrictEqual(w.combat.forced(7), { by: [], killAura: false });
  w.close();
});
test("with everything off a bot has no work on the game tick", async () => {
  const { w, bot } = start({ rescue: false, rescueFight: false }, {});
  await wait(1000); assert.strictEqual(bot.listenerCount("physicsTick"), 0);
  await w.request("PUT", "/combat/:id/config", 7, { killAura: true }); assert.strictEqual(bot.listenerCount("physicsTick"), 1);
  await w.request("PUT", "/combat/:id/config", 7, { killAura: false }); assert.strictEqual(bot.listenerCount("physicsTick"), 0);
  w.close();
});
test("a crowded grinder: dying mobs, spiders and mobs at other heights don't make it hit gently", async () => {
  const { w, bot } = start({}, { items: [item("diamond_sword")] });
  w.combat.setOverride(7, "xpfarm", { killAura: true, auraDefend: false, auraNeutral: false, auraAnimals: false, auraIgnoreNamed: false, auraNeverNames: ["Rex"], auraYRange: 0, auraWeapon: "sword" });
  let target = null; const fresh = () => { if (target) bot.remove(target); target = bot.spawnMob("zombie", 5000.5, 64, 5002.5, { tag: "Zombie #1" }); }; fresh();
  bot.spawnMob("zombie", 5000.9, 64, 5002.7, { meta: { health: 0 } }); bot.spawnMob("zombie", 5001.1, 64, 5002.9, { tag: "Zombie #2", meta: { health: 0 } });
  bot.spawnMob("spider", 5001.5, 64, 5002.5); bot.spawnMob("skeleton", 5000.2, 65, 5002.5); bot.spawnMob("skeleton", 5000.2, 63, 5003.5); bot.spawnMob("cow", 4999.5, 64, 5003);
  await wait(10000);
  const gaps = () => bot.attacks.slice(1).map((a, i) => a.t - bot.attacks[i].t);
  assert.ok(gaps().length >= 13 && gaps().every(g => g >= 625 && g <= 750), String(gaps())); assert.strictEqual(bot.swings, 0); assert.ok(bot.attacks.every(a => a.name === "zombie"));
  // Something protected walks in: gentle again, also with mobs at other heights around.
  for (const [name, more] of [["villager", {}], ["zombie", { tag: "Rex" }], ["wolf", { meta: { flags: 4 } }], ["pig", { meta: { baby: true } }]]) {
    fresh(); const e = bot.spawnMob(name, 5001.2, 65, 5002.5, more); await wait(1000); bot.attacks.length = 0; await wait(3000);
    assert.ok(gaps().length && gaps().every(g => g < 590), `${name}: ${gaps()}`); assert.ok(!bot.attacks.some(a => a.e === e)); bot.remove(e);
  }
  fresh(); const other = bot.spawnPlayer("Stranger", 5001.2, 64, 5002.5); await wait(1000); bot.attacks.length = 0; await wait(3000); assert.ok(gaps().length && gaps().every(g => g < 590), "a player"); bot.remove(other); fresh();
  w.combat.setOverride(7, "xpfarm", { killAura: true, auraDefend: false, auraNoSweep: true }); await wait(1000); bot.attacks.length = 0; await wait(3000); assert.ok(gaps().length && gaps().every(g => g < 590), "a job asked for it");
  w.close();
});
test("the count of hits without a kill starts again with another target", async () => {
  const { w, bot } = start({ killAura: true, auraDefend: false }, { items: [item("diamond_sword")] });
  const a = bot.spawnMob("zombie", 5000.5, 64, 5002.8), b = bot.spawnMob("husk", 5000.5, 64, 4997.5);
  for (let i = 0; i < 6; i++) { a.position.z = i % 2 ? 5003.8 : 5002.8; b.position.z = i % 2 ? 4998.2 : 4997.5; await wait(7000); }
  assert.ok(bot.attacks.filter(x => x.e === a).length > 25); assert.strictEqual(w.logged(/didn't die/).length, 0);
  await wait(25000); assert.ok(w.logged(/didn't die/).length, "one it keeps hitting is still left alone"); w.close();
});

// ---- with something to guard (the Bodyguard plugin) ----
const guarding = (w, bot, more = {}) => { const ward = { position: new (bot.entity.position.constructor)(5000.5, 64, 5010.5) }; w.combat.setOverride(7, "bodyguard", { killAura: true, auraDefend: true, defendRadius: 10, auraHostile: true, auraHitBack: true, auraWard: () => ward.position && { position: ward.position, radius: 10 }, ...more }); return ward; };
test("a guard goes for what is near its ward, nearest to the ward first, creepers too, and leaves the rest", async () => {
  const { w, bot } = start({}, { items: [item("diamond_sword")] }), ward = guarding(w, bot);
  const far = bot.spawnMob("zombie", 5000.5, 64, 4994.5); await wait(1500);
  assert.strictEqual(w.combat.stats(7).chasing, null, "16 blocks from its ward, though near the bot"); bot.remove(far);
  bot.spawnMob("zombie", 5000.5, 64, 5005.5); const c = bot.spawnMob("creeper", 5001.5, 64, 5012.5); await wait(1000);
  assert.strictEqual(w.combat.stats(7).chasing, "creeper"); bot.remove(c); await wait(1000);
  assert.strictEqual(w.combat.stats(7).chasing, "zombie");
  ward.position = null; await wait(1500); assert.strictEqual(w.combat.stats(7).chasing, "zombie", "nothing to guard: it looks after itself");
  w.close();
});
test("what hurt the ward is fair game: an archer out of reach, a calm piglin and an enderman, for 30 seconds", async () => {
  for (const [name, z] of [["skeleton", 5026.5], ["zombified_piglin", 5012.5], ["enderman", 5012.5]]) {
    const { w, bot } = start({}, { items: [item("diamond_sword")] }); guarding(w, bot);
    const e = bot.spawnMob(name, 5000.5, 64, z); await wait(1500); assert.strictEqual(w.combat.stats(7).chasing, null, name);
    w.combat.markAttacker(e); await wait(1000); assert.strictEqual(w.combat.stats(7).chasing, name.replace("_", " "));
    await wait(31000); assert.strictEqual(w.combat.stats(7).chasing, null, `${name}: forgotten`); w.close();
  }
});
test("something that gets to the ward goes before the archer it is after", async () => {
  const { w, bot } = start({}, { items: [item("diamond_sword")] }); guarding(w, bot); const s = bot.spawnMob("skeleton", 5000.5, 64, 5026.5); w.combat.markAttacker(s); await wait(1000);
  assert.strictEqual(w.combat.stats(7).chasing, "skeleton"); bot.spawnMob("zombie", 5000.5, 64, 5012.5); await wait(1800); assert.strictEqual(w.combat.stats(7).chasing, "zombie"); w.close();
});
test("a guard and players: never, only attackers, or everybody but friends, trusted players, own bots and villagers that look like one", async () => {
  const { w, bot } = start({}, { items: [item("diamond_sword")] }, { trusted: ["Trusty"] }); w.connect({ id: 8, username: "OwnBot", at: [9000.5, 64, 9000.5] });
  const at = [5000.5, 64, 5003]; let e;
  const hits = async (name, players, mark) => { guarding(w, bot, { auraPlayers: players, auraFriends: ["pal"] }); e = bot.spawnPlayer(name, ...at); if (mark) w.combat.markAttacker(e); const n = bot.attacks.length; await wait(2000); bot.remove(e); return bot.attacks.length > n; };
  assert.strictEqual(await hits("Stranger", false, true), false); assert.strictEqual(await hits("Stranger", "attackers", false), false); assert.strictEqual(await hits("Stranger", "attackers", true), true);
  for (const friend of ["Pal", "Trusty", "OwnBot"]) for (const how of ["attackers", true]) assert.strictEqual(await hits(friend, how, true), false, `${friend} ${how}`);
  assert.strictEqual(await hits("Stranger", true, false), true);
  w.close();
});
