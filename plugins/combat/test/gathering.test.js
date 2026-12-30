const { createWorld, wait, item, HOME } = require("./rig");
const test = require("node:test");
const assert = require("node:assert");
const { DEFAULTS, GATHERING } = require("../src/fields");
const FAR = [5000, 64, 0], AT_HOME = [HOME.x + 0.5, 64, HOME.z + 0.5];
const home = { homeSpot: HOME };
// ids that gather now
const world = (settings, ids = [7]) => { const on = new Set(ids), w = createWorld({ settings, jobs: { gathering: { has: id => on.has(id) } } }); w.on = on; return w; };
const put = (w, id, body) => w.request("PUT", "/combat/:id/config", id, body);

test("a bot that gathers starts protected, any other one doesn't", async () => {
  const w = world({}); w.connect({ at: FAR }); w.connect({ id: 8, at: FAR });
  const a = await w.overview(7), b = await w.overview(8);
  for (const [k, v] of Object.entries(GATHERING)) { assert.strictEqual(a.config[k], v, k); assert.strictEqual(b.config[k], DEFAULTS[k], k); }
  assert.strictEqual(a.config.traceHide, true); assert.strictEqual(a.gathers, true); assert.deepStrictEqual(a.otherwise, []);
  assert.strictEqual(w.logged(/This bot gathers.*NoFall, Kill Aura/).length, 1);
  w.on.delete(7); await wait(1000); assert.strictEqual((await w.overview(7)).config.noFall, false); assert.strictEqual(w.read("combat_bots"), null); w.close();
});
test("so does a bot that builds, but not one whose options were saved with everything off", async () => {
  const w = createWorld({ settings: { combat_bots: { 8: { ...DEFAULTS, fleeLow: false } } }, jobs: { building: { has: () => true } } }), before = w.read("combat_bots"); w.connect({ at: FAR }); w.connect({ id: 8, at: FAR });
  const a = await w.overview(7), b = await w.overview(8); for (const k of Object.keys(GATHERING)) assert.strictEqual(a.config[k], GATHERING[k], k);
  assert.strictEqual(b.config.killAura, false); assert.strictEqual(b.config.rescue, true); assert.strictEqual(b.config.rescueFight, true); assert.deepStrictEqual(w.read("combat_bots"), before); w.close();
});
test("a request for another plugin counts as gathering", async () => {
  const w = world({}, []); w.shared.gathering = { onRequest: id => id === 7 }; w.connect({ at: FAR }); assert.strictEqual((await w.overview(7)).config.noFall, true); w.close();
});
test("what someone chose stays, in either order", async () => {
  const w = world({}); w.connect({ at: FAR });
  await put(w, 7, { noFall: false }); let c = (await w.overview(7)); assert.strictEqual(c.config.noFall, false); assert.strictEqual(c.config.killAura, true); assert.deepStrictEqual(c.otherwise, ["noFall"]);
  await put(w, 7, { auraRange: 3 }); c = await w.overview(7); assert.strictEqual(c.config.noFall, false); assert.strictEqual(c.config.killAura, true); assert.strictEqual(c.config.auraRange, 3);
  // Not gathering: a bot whose options were saved while it gathered has no NoFall or Kill Aura left over.
  w.on.delete(7); assert.strictEqual((await w.overview(7)).config.killAura, false);
  // Switched off by hand before it ever gathered.
  w.connect({ id: 8, at: FAR }); await put(w, 8, { killAura: true }); await put(w, 8, { killAura: false }); w.on.add(8);
  c = await w.overview(8); assert.strictEqual(c.config.killAura, false); assert.strictEqual(c.config.noFall, true); w.close();
});
test("options saved by an older version count as chosen, but a home spot alone doesn't", async () => {
  const w = world({ combat_bots: { 7: { ...DEFAULTS, auraRange: 3 }, 8: { ...DEFAULTS, ...home } } }, [7, 8]); w.connect({ at: FAR }); w.connect({ id: 8, at: FAR });
  let a = await w.overview(7); assert.strictEqual(a.config.noFall, false); assert.ok(a.otherwise.includes("noFall") && a.otherwise.includes("killAura"));
  const b = await w.overview(8); assert.strictEqual(b.config.noFall, true); assert.deepStrictEqual(b.config.homeSpot, HOME);
  assert.strictEqual((await w.request("POST", "/combat/:id/gathering-options", 7)).status, 200);
  a = await w.overview(7); assert.strictEqual(a.config.noFall, true); assert.strictEqual(a.config.auraRange, 3); assert.deepStrictEqual(a.otherwise, []); w.close();
});
test("near home all of it but NoFall rests, hiding from a trace doesn't", async () => {
  const w = world({ combat_bots: { 7: { chosen: ["homeSpot", "traceHideText"], ...home, traceHideText: "is following you" } } }), bot = w.connect({ at: FAR });
  await wait(600); assert.strictEqual(w.combat.isResting(7), false); const z = bot.spawnMob("zombie", 5001.5, 64, 0); await wait(1000); assert.ok(bot.attacks.length > 0); bot.remove(z);
  bot.jump(bot.homeAt); await wait(600); const n = bot.attacks.length; bot.spawnMob("zombie", HOME.x + 1.5, 64, HOME.z + 0.5); await wait(2000);
  assert.strictEqual(bot.attacks.length, n); assert.strictEqual(w.combat.isResting(7), true); bot.give(item("iron_helmet")); bot.give(item("totem_of_undying")); await wait(2000); assert.strictEqual(bot.inventory.slots[5], null, "armor rests too"); assert.strictEqual(bot.inventory.slots[45], null, "totem rests too");
  bot.say("Somebody is following you!"); await wait(5000); assert.ok(bot.chats.includes("/spawn")); w.close();
});
test("NoFall works near home as well, for any job, but never with the bucket there", async () => {
  for (const [at, more, ids, claims, pours] of [[FAR, {}, [7], true], [AT_HOME, {}, [7], true], [AT_HOME, { noFall: true }, [], true], [AT_HOME, { noFall: true, homeAll: true }, [], true], [AT_HOME, {}, [], false],
    [AT_HOME, { noFallMode: "both" }, [7], true], [AT_HOME, { noFallMode: "bucket" }, [7], false], [FAR, { noFallMode: "bucket" }, [7], false, true]]) {
    const w = world({ combat_bots: { 7: { chosen: ["homeSpot", ...Object.keys(more)], ...home, ...more } } }, ids), bot = w.connect({ at, items: [item("bread"), item("water_bucket")] }), e = bot.entity; await wait(600);
    e.onGround = false; e.position.y = 90; await wait(50); e.position.y = 86; e.velocity.y = -1; await wait(50);
    bot._client.write("position", { x: 0, y: 86, z: 0, onGround: false, flags: { onGround: false } });
    assert.strictEqual(bot.packets.at(-1).data.flags.onGround, claims, JSON.stringify([at, more, ids]));
    e.position.y = 72; await wait(500); e.position.y = 66; await wait(100); assert.strictEqual(bot.uses.includes("water_bucket"), !!pours, JSON.stringify([at, more])); w.close();
  }
});
test("it leaves neutral mobs and animals alone, but hits back", async () => {
  const w = world({}), bot = w.connect({ at: FAR }), wolf = bot.spawnMob("wolf", 5001.5, 64, 0); bot.spawnMob("cow", 5000, 64, 1.5);
  await wait(1500); assert.strictEqual(bot.attacks.length, 0);
  bot.hurt(17, wolf); await wait(1500); assert.ok(bot.attacks.length > 0); assert.ok(bot.attacks.every(a => a.name === "wolf"));
  await wait(31000); const n = bot.attacks.length; await wait(1500); assert.strictEqual(bot.attacks.length, n); w.close();
});
test("the chat text of one bot serves the others, until they disagree", async () => {
  const w = world({}), text = async id => (await w.overview(id)).config.traceHideText; w.connect({ at: FAR }); w.connect({ id: 8, at: FAR }); w.connect({ id: 9, at: FAR });
  assert.match(w.combat.gatheringNotes(7).join(" "), /isn't working yet/); assert.match(w.combat.gatheringNotes(7).join(" "), /can kick or ban a bot for NoFall or Kill Aura/);
  await put(w, 8, { traceHideText: "is following you" }); assert.strictEqual(await text(7), "is following you"); assert.doesNotMatch(w.combat.gatheringNotes(7).join(" "), /working yet/);
  await put(w, 9, { traceHideText: "" }); assert.strictEqual(await text(9), "", "emptied by hand: never hides");
  await put(w, 9, { traceHideText: "tracks you" }); assert.strictEqual(await text(7), ""); assert.strictEqual(await text(9), "tracks you"); w.close();
});
