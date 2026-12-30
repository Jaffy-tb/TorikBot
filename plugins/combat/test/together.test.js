// Saving itself in the middle of a job of another plugin, with the real plugin next to this one.
const { live, Vec3, sleep } = require("./alive");
const path = require("node:path");
const fs = require("node:fs");
const test = require("node:test");
const assert = require("node:assert");
const near = p => fs.existsSync(path.join(__dirname, "../..", p));

test("a gathering bot is saved from water, a block on its head and a zombie, and still brings what it was sent for", { skip: !(live && near("gathering/test/support/plugin.js")) && "needs the Gathering plugin", timeout: 150000 }, async () => {
  const { loadPlugin } = require("../../gathering/test/support/plugin");
  const w = await live({ size: 7, items: [[36, "iron_pickaxe"], [37, "iron_sword"]], build: b => { b.fill([20, 45, 2], [32, 64, 14], "water"); b.set(12, 58, 9, "diamond_ore"); b.set(14, 56, 9, "diamond_ore"); b.set(40, 58, 9, "diamond_ore"); } });
  const p = loadPlugin({ jobs: { 1: { resources: ["diamond"], homeCommand: "", explore: false } }, running: { 1: true }, shared: w.shared });
  const diamonds = () => w.slots.reduce((n, i) => n + (i?.name === "diamond" ? i.count : 0), 0);
  try {
    p.join(w.bot);
    assert.ok(await w.until(60, () => diamonds() >= 1), "no first diamond");
    // The pool, deep down, with the job running on.
    w.teleport(new Vec3(26, 46, 8)); w.s.air = 90; await w.until(12); assert.ok(!w.s.dead, "drowned");
    const q = w.log.pos.floored(); for (const y of [1, 2]) if (w.get(q.x, q.y + y, q.z) === "air") w.set(q.x, q.y + y, q.z, "gravel");
    w.s.spawnMob("zombie", q.x + 6, 65, q.z); await w.until(10); assert.ok(!w.s.dead);
    assert.ok(await w.until(60, () => diamonds() >= 2), `no second diamond (${JSON.stringify((await p.job())?.status)})`); assert.ok(!w.s.dead);
    assert.ok(w.combat.stats(1).rescues > 0, "it never had to save itself");
  } catch (e) { e.message += `\nhealth ${w.log.health}, at ${w.log.pos}, hurt by ${w.s.hurt.map(h => h.type)}\n${[...w.lines, ...p.logs.map(l => l.text)].slice(-25).join("\n")}`; throw e; }
  finally { await p.close(); w.end(); }
});

const walks = path.join(process.env.TORIKBOT_CORE || path.join(__dirname, "../../../core"), "src/bot/walking.js");
test("in lava on a walk with core's own walking: out, put out, and on to where it was going", { skip: !(live && fs.existsSync(walks)) && "needs core", timeout: 90000 }, async () => {
  const w = await live({ items: [[9, "water_bucket"], [36, "iron_pickaxe"]], prepare: bot => require(walks).install(bot, { log() {} }), build: b => b.fill([11, 64, 4], [13, 64, 12], "lava") });
  try {
    w.teleport(new Vec3(12, 64, 8)); let there = false; w.bot.pathfinder.goto(new w.goals.GoalNear(24, 65, 8, 1)).then(() => { there = true; }, e => w.lines.push(`the walk ended: ${e.message}`));
    await w.until(20, () => there); assert.ok(!w.s.dead); assert.ok(there, `didn't get there: ${w.log.pos}\n${w.lines.join("\n")}`);
    assert.strictEqual(w.s.poured, 1); assert.strictEqual(w.s.scooped, 1); assert.ok(w.s.hurt.filter(h => h.type === "lava").length <= 4);
  } finally { w.end(); }
});
test("builders finish their work with this plugin watching over them", { skip: !near("building/test/support/build.js") && "needs the Base building plugin", timeout: 200000 }, async () => {
  const { createWorld } = require("../../building/test/support/world"), { runBuild } = require("../../building/test/support/build"), { build } = require("../../building/src/planner");
  const Database = require("better-sqlite3"), plugin = require("..");
  const w = await createWorld({ ground: 64, size: 4, build() {} }), db = new Database(":memory:"), lines = [], connects = [];
  db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT); CREATE TABLE trusted_players(name TEXT); CREATE TABLE chests(id INTEGER PRIMARY KEY, x INT, y INT, z INT, role TEXT, name TEXT, detected_name TEXT, enabled INT DEFAULT 1)");
  try {
    const bots = [await w.join("bot0", new Vec3(-1.5, 65, 0.5)), await w.join("bot1", new Vec3(-1.5, 65, 1.5))];
    plugin.init({ db, log: (l, text) => lines.push(text), bots: { onConnect: f => connects.push(f), list: () => bots.map((b, i) => ({ id: i + 1, name: b.username, username: b.username, state: { status: "online" } })), notify() {}, isStorageBot: () => false }, bot: { goals: w.goals }, tasks: { busy: () => false }, http: { get() {}, put() {}, post() {} } });
    const api = globalThis.TorikBotShared.combat;
    bots.forEach((b, i) => { for (const f of connects) f(b, { id: i + 1, name: b.username }); b.emit("spawn"); });
    const plan = build({ site: "ground", rooms: [{ type: "bedroom" }], proof: "both" }, w.registry), e = plan.entrance;
    // A false alarm in the middle of it: the server says a block hurts, and nothing is there.
    setTimeout(() => { const kinds = w.registry.loginPacket.dimensionCodec["minecraft:damage_type"]; bots[0]._client.emit("registry_data", kinds); bots[0]._client.emit("damage_event", { entityId: bots[0].entity.id, sourceTypeId: kinds.entries.findIndex(k => k.key === "minecraft:in_wall"), sourceCauseId: 0 }); }, 8000);
    const r = await runBuild(w, { bp: plan, origin: { x: 1 - e.x, y: 65 - (e.y - 1), z: -e.z }, bots, ms: 170000, others: { combat: api, jobs: { building: { has: () => true } } } });
    assert.deepStrictEqual(r.wrong.slice(0, 5), []); assert.ok(r.project.finished(), `not finished: ${JSON.stringify(r.views)}\n${lines.join("\n")}`);
    assert.strictEqual(api.stats(1).rescues, 1); assert.strictEqual(api.stats(2).rescues, 0);
  } finally { plugin.shutdown?.(); w.close(); db.close(); }
});
