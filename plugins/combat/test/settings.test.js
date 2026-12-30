const { createWorld, wait, item, Vec3 } = require("./rig");
const test = require("node:test");
const assert = require("node:assert");
const { apply, DEFAULTS } = require("../src/fields");
const { createSaved } = require("../src/saved");
const { createHomes } = require("../src/home");
const PATH = "/combat/:id/config";

test("what is on and off for a new bot", () => {
  for (const k of ["noFall", "flight", "autoEat", "autoTotem", "autoArmor", "killAura", "auraPlayers", "escapePlayers", "homeAll"]) assert.strictEqual(DEFAULTS[k], false, k);
  for (const k of ["auraHostile", "auraAnimals", "traceHide", "fleeLow", "fleeWatch", "recoverItems", "useKits", "regear", "storageArmor", "homeSafe"]) assert.strictEqual(DEFAULTS[k], true, k);
});
test("wrong values are refused with a reason", () => {
  for (const [sent, why] of [[{ auraRange: 20 }, /from 1 to 6/], [{ noFallMode: "magic" }, /one of/], [{ traceHideCommand: "spawn" }, /must start with \//], [{ traceHideCommand: "" }, /must start with \//], [{ fleeCommand: "rtp" }, /must start with \//], [{ homeSpot: "1 2" }, /three numbers/], [{ fleeHealth: 18 }, /higher than/]])
    assert.throws(() => apply(sent), e => e.status === 400 && why.test(e.message), JSON.stringify(sent));
});
test("values are tidied", () => {
  const s = apply({ auraIgnore: "Pig, minecraft:cow, pig", auraNeverNames: "Rex, Bob", traceHideMinutes: "10", traceAwayCommand: "", homeSpot: "10 64 -20", useKits: 0, fleeHealth: 8, escapeCommand: "" });
  assert.deepStrictEqual(s.auraIgnore, ["pig", "cow"]); assert.deepStrictEqual(s.auraNeverNames, ["Rex", "Bob"]);
  assert.strictEqual(s.traceHideMinutes, 10); assert.strictEqual(s.traceAwayCommand, ""); assert.deepStrictEqual(s.homeSpot, { x: 10, y: 64, z: -20 });
  assert.strictEqual(s.useKits, false); assert.strictEqual(s.fleeHealth, 8); assert.strictEqual(s.escapeCommand, "/rtp");
  assert.strictEqual(apply({ homeSpot: "" }, s).homeSpot, null); assert.strictEqual(apply({ noSuchThing: 1 }).noSuchThing, undefined);
});
test("saved options are read once, and again only after a write", () => {
  const w = createWorld({ settings: { combat_bots: { 7: { killAura: true } } } }), s = createSaved(w.ctx.db);
  s.options(7); const n = w.stats.settingsReads, a = s.options(7); for (let i = 0; i < 50; i++) s.options(7);
  assert.strictEqual(w.stats.settingsReads, n); assert.strictEqual(s.options(7), a); assert.throws(() => { "use strict"; a.killAura = false; });
  w.put("combat_bots", { 7: { killAura: false }, 8: { auraRange: 3 } }); assert.strictEqual(s.options(7).killAura, false);
  s.change(7, { autoTotem: true }); assert.strictEqual(s.options(7).autoTotem, true); assert.strictEqual(w.read("combat_bots")[8].auraRange, 3);
  s.fleeing.set(7, { phase: "leaving" }); assert.strictEqual(s.fleeing.get(7).phase, "leaving"); s.fleeing.set(7, null); assert.strictEqual(s.fleeing.get(7), null); assert.deepStrictEqual(w.read("combat_flee"), {});
  w.close();
});
test("without core's settings counter a change shows within a second", async () => {
  const w = createWorld({ counter: false }), s = createSaved(w.ctx.db); assert.strictEqual(s.options(7).killAura, false);
  w.put("combat_bots", { 7: { killAura: true } }); await wait(1000); assert.strictEqual(s.options(7).killAura, true); w.close();
});
test("where home is", () => {
  const w = createWorld(), s = createSaved(w.ctx.db), h = createHomes(s), at = () => { h.forget(7); return h.of(7); };
  assert.strictEqual(at(), null);
  w.db.prepare("INSERT INTO chests(x,y,z,role) VALUES(1,2,3,'dropoff')").run(); assert.deepStrictEqual(at(), { x: 1, y: 2, z: 3, from: "the storage Drop-Off chest" });
  w.put("inventory_drop_config", { homeSpot: { x: 4, y: 5, z: 6 } }); assert.strictEqual(at().x, 4);
  w.put("gathering_jobs", { 7: { homePosition: { x: 7, y: 8, z: 9 } } }); assert.strictEqual(at().from, "the gathering job");
  w.put("combat_bots", { 7: { homeSpot: { x: 0, y: 64, z: 0 } } }); assert.strictEqual(at().from, "this page"); w.close();
});
test("routes", async () => {
  const w = createWorld({ settings: { gathering_running: { 8: true } } }), bot = w.connect({ at: [40.7, 64, -3.2], items: [item("diamond_sword", { sharpness: 5, xp: 2 }), item("iron_helmet")] }); w.connect({ id: 8 });
  const put = (id, body) => w.request("PUT", PATH, id, body), post = (what, id, body) => w.request("POST", `/combat/:id/${what}`, id, body);
  assert.strictEqual((await put(99, {})).status, 404); assert.strictEqual((await put(7, { auraRange: 99 })).status, 400);
  const saved = await put(7, { killAura: true }); assert.strictEqual(saved.status, 200); assert.strictEqual(saved.body.bots[0].config.killAura, true); assert.strictEqual(w.told(/Combat: Kill Aura on/).length, 1);
  const no = await put(8, { flight: true }); assert.strictEqual(no.status, 409); assert.match(no.body.error, /gathering/);
  const gear = await post("gear-up", 7); assert.strictEqual(gear.status, 409); assert.match(gear.body.error, /no home yet/);
  const h = await post("home-here", 7); assert.deepStrictEqual(h.body.bots[0].config.homeSpot, { x: 40, y: 64, z: -4 }); assert.strictEqual(h.body.bots[0].home.near, true);
  assert.match((await post("fly", 7, { action: "up" })).body.error, /Turn Flight on/); await put(7, { flight: true }); assert.match((await post("fly", 7, { action: "up" })).body.error, /paused near home/);
  await put(7, { homeSafe: false }); assert.strictEqual((await post("fly", 7, { action: "to", x: 1, y: "", z: 3 })).status, 400);
  assert.strictEqual((await post("fly", 7, { action: "up", blocks: 3 })).body.bots[0].live.flyingTo, "40, 67, -4");
  const a = (await w.request("GET", "/combat/:id/armor", 7)).body; assert.strictEqual(a.plan[0].best, "iron_helmet"); assert.deepStrictEqual(a.weapons[0], { slot: 36, name: "diamond_sword", customName: null, xpBoost: 2, enchants: ["sharpness 5"] });
  assert.strictEqual((await w.request("GET", "/combat")).body.defaults.killAura, false); assert.ok(bot); w.close();
});
test("after shutdown nothing is left behind", async () => {
  const w = createWorld({ settings: { combat_bots: { 7: { killAura: true, noFall: true, flight: true } } } }), bot = w.connect({ at: [5000, 64, 0] });
  await wait(500); bot.leave(); assert.strictEqual(bot.physics.gravity, 0.08);
  for (const ev of ["physicsTick", "health", "messagestr", "entitySpawn"]) assert.strictEqual(bot.listenerCount(ev), 0, ev);
  const shared = w.shared; w.close(); assert.strictEqual(shared.combat, undefined);
});
// 2.2.7: a proxy had the bot in its waiting world, and that was "More than 250 blocks from home".
test("in the server's waiting world: not far from home, and nothing it does there counts", async () => {
  const w = createWorld({ settings: { combat_bots: { 7: { homeSafe: true, homeSpot: { x: 10, y: 64, z: 10 }, killAura: true } } } }), bot = w.connect({ id: 7, at: [10.5, 64, 10.5] });
  const far = () => [...w.logs.map(l => l.text ?? l.message ?? String(l)), ...w.notes.map(n => n.text ?? String(n))].filter(t => /More than .* blocks from home/.test(t)).length;
  await wait(11000); bot.torikWaiting = true; bot.jump(new Vec3(3000.5, 72, 0.5)); await wait(5000); assert.strictEqual(far(), 0);
  bot.jump(new Vec3(10.5, 64, 10.5)); bot.torikWaiting = false; await wait(3000); assert.strictEqual(far(), 0);
  bot.jump(new Vec3(3000.5, 64, 0.5)); await wait(3000); assert.ok(far() > 0, "really far away, it does say so"); bot.leave();
});
test("a hold of core's own on the bot: this plugin's holds are added and taken off as usual", () => {
  const { createHold } = require("../src/hold"), core = Promise.resolve(); let own = null;
  const bot = { on() {}, pathfinder: {} }; Object.defineProperty(bot, "torikHold", { get: () => own || core, set: v => { own = v; } });
  const hold = createHold({ bot, log() {}, tell() {}, stopMoving() {} }); hold.take("flee"); assert.ok(own); assert.strictEqual(hold.top(), "flee"); hold.drop("flee"); assert.strictEqual(own, null);
});
