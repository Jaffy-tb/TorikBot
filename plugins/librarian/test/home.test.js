// A run while Combat & safety has the bot away from the hall, and the way home (1.4.38).
const test = require("node:test");
const assert = require("node:assert");
const { EventEmitter } = require("node:events");
const Database = require("better-sqlite3");
const { Vec3 } = require("vec3");
const plugin = require("..");
const { comeHome, AGAIN_MS } = require("../src/home");
const nap = ms => new Promise(r => setTimeout(r, ms));
const until = async (f, ms = 8000) => { const end = Date.now() + ms; while (!f() && Date.now() < end) await nap(20); return f(); };
const HALL = { x: 12, y: 64, z: 12 };

function setup() {
  globalThis.TorikBotShared = {};
  const db = new Database(":memory:"); db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)");
  const ticks = [], routes = {}, connects = [], logs = [], said = [], list = [{ id: 1, name: "Reader", state: { status: "online" } }];
  const on = m => (p, f) => { routes[`${m} ${p}`] = f; };
  plugin.init({ db, log: (level, text) => logs.push([level, text]), bot: { goals: { GoalNear: class {} } }, schedule: { every: (ms, f) => ticks.push(f) }, status: { add() {} },
    http: { get: on("GET"), put: on("PUT"), post: on("POST") },
    bots: { list: () => list, storageBotId: () => null, notify: (id, t) => said.push(t), onConnect: f => connects.push(f), addStorageBotVeto() {} } });
  const bot = new EventEmitter();
  Object.assign(bot, { _client: new EventEmitter(), entities: {}, health: 20, inventory: { items: () => [], slots: [] }, chats: [], setControlState() {}, clearControlStates() {}, blockAt: () => null, findBlocks: () => [], registry: { blocksByName: {}, itemsByName: {} },
    entity: { position: new Vec3(400, 64, 400), velocity: { x: 0, y: 0, z: 0 }, onGround: true }, pathfinder: { setGoal() {}, stop() {}, movements: {}, goto: async () => {} }, chat: t => bot.chats.push(t) });
  for (const f of connects) f(bot, { id: 1 });
  const call = (key, body = {}) => { let out; routes[key]({ params: { id: "1" }, body }, { json: v => { out = v; }, status: () => ({ json: v => { out = v; } }) }); return out; };
  call("PUT /librarian/config", { hallSpot: HALL });
  return { ticks, bot, logs, said, call, view: () => call("GET /librarian").bots[0], errors: () => logs.filter(l => l[0] === "error").map(l => l[1]), started: () => logs.some(l => /Librarian run started/.test(l[1])) };
}

test("a bot that ran from a mob: the run waits until it is back, without an error or a /home of its own", async () => {
  const t = setup(); let fleeing = true;
  globalThis.TorikBotShared.combat = { isFleeing: () => fleeing };
  t.call("POST /librarian/:id/run"); await nap(700);
  assert.deepStrictEqual([t.errors(), t.bot.chats, t.view().running], [[], [], true]);
  assert.match(t.view().detail, /waiting: Combat & safety has the bot/);
  t.bot.entity.position = new Vec3(12, 64, 12); fleeing = false;
  assert.ok(await until(t.started), "it starts by itself once the bot is back");
  assert.ok(!t.errors().some(e => /outside its walking area/.test(e)));
  t.call("POST /librarian/:id/stop"); await until(() => !t.view().running);
});
test("it runs from a mob right after the run started: no /home once Combat brought it back, no error", async () => {
  const t = setup(); let fleeing = false;
  globalThis.TorikBotShared.combat = { isFleeing: () => fleeing };
  t.call("POST /librarian/:id/run"); await nap(300);   // it already stands still for /home
  let free; fleeing = true; t.bot.torikHold = new Promise(r => { free = r; }); await nap(1000);
  t.bot.entity.position = new Vec3(12, 64, 12); fleeing = false; t.bot.torikHold = null; free();
  assert.ok(await until(t.started, 4000)); assert.deepStrictEqual(t.bot.chats, []);
  assert.ok(!t.errors().some(e => /outside its walking area/.test(e)));
  t.call("POST /librarian/:id/stop"); await until(() => !t.view().running);
});
test("a waiting run can be stopped", async () => {
  const t = setup(); globalThis.TorikBotShared.combat = { isHiding: () => true };
  t.call("POST /librarian/:id/run"); await nap(50); t.call("POST /librarian/:id/stop");
  assert.ok(await until(() => !t.view().running)); assert.ok(!t.started()); assert.deepStrictEqual(t.errors(), []);
});
test("away without a reason: /home, and then the run starts", async () => {
  const t = setup();
  t.bot.chat = c => { t.bot.chats.push(c); setTimeout(() => { t.bot.entity.position = new Vec3(12, 64, 12); }, 50); };
  t.call("POST /librarian/:id/run"); assert.ok(await until(t.started)); assert.deepStrictEqual(t.bot.chats, ["/home"]);
  t.call("POST /librarian/:id/stop"); await until(() => !t.view().running);
});
test("nothing for kits and only their emeralds left: the run waits and takes nothing (1.4.41)", async () => {
  const t = setup(); globalThis.TorikBotShared.storage = { stock: n => n === "emerald" ? 1100 : 0 }; t.bot.entity.position = new Vec3(12, 64, 12);
  t.call("PUT /librarian/config", { hardEmeraldFloor: 1000, kitsEmeralds: 200, emeraldFloor: 0 });
  t.call("POST /librarian/:id/job", { on: true }); t.ticks.forEach(f => f());
  assert.ok(await until(() => t.view().last)); assert.match(t.view().last.message, /1100 emeralds, and what is under 1200 is kept for kits/); assert.ok(!t.started());
});
test("the home command: again after a while, sooner when something else took the bot over, never /rtp", async () => {
  const x = {}, seen = []; let at = 1e9, held = false;
  const go = () => comeHome({ bot: {}, x, command: "/home", arrived: () => false, interrupted: () => false, held: () => held, now: () => at, homeStill: async (b, o) => { seen.push(o); return false; } });
  assert.strictEqual(await go(), true); assert.strictEqual(await go(), false);
  at += AGAIN_MS; held = true; assert.strictEqual(await go(), true); held = false; assert.strictEqual(await go(), true);
  assert.strictEqual(seen.length, 3); assert.ok(seen.every(o => o.homeCommand === "/home" && !o.rtpCommand));
});
