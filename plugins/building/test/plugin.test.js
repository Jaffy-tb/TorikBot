// The plugin as a whole with a stand-in for core: zones, jobs that wait, and what a build uses.
const test = require("node:test"), assert = require("node:assert"), Database = require("better-sqlite3");
const { EventEmitter } = require("node:events"), { Vec3 } = require("vec3");
const plugin = require("../index"), zones = require("../src/zones"), { createSupplies } = require("../src/supplies");
const { createProject } = require("../src/project"), { Blueprint } = require("../src/blueprint"), { facts } = require("../src/blocks");
const reg = require("prismarine-registry")("26.1"), wait = ms => new Promise(r => setTimeout(r, ms));
function setup(jobs = {}, extra = {}, db = null) {
  if (!db) { db = new Database(":memory:"); db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)"); }
  const routes = {}, timers = [], connect = [], list = [1, 2, 3].map(id => ({ id, name: `bot${id}`, state: { status: "offline" } })), put = k => (p, fn) => { routes[`${k} ${p}`] = fn; };
  const shared = globalThis.TorikBotShared = { jobs, ...extra };
  plugin.init({ db, log() {}, http: { get: put("get"), post: put("post"), put: put("put"), delete: put("delete") }, bot: { goals: {} }, schedule: { every: (ms, fn) => timers.push(fn) },
    bots: { list: () => list, notify() {}, onConnect: fn => connect.push(fn), storageBotId: () => 3 } });
  const call = async (k, p, params = {}, body = {}) => { let code = 200, out; await routes[`${k} ${p}`]({ params, body, query: {} }, { status(c) { code = c; return this; }, json(v) { out = v; } }); return { code, out }; };
  const base = async (over = {}) => { const r = await call("post", "/building/builds", {}, { name: "Test", plan: { rooms: [{ type: "bedroom", options: {} }] } }), bid = r.out.result.id; const m = await call("put", "/building/builds/:bid", { bid }, { at: "100 70 100", ...over }); assert.equal(m.code, 200, m.out.error); return bid; };
  return { db, call, base, shared, tick: async () => { for (const t of timers) t(); await wait(20); }, set: (k, v) => db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(k, JSON.stringify(v)), connect: (id, bot) => connect.forEach(f => f(bot, { id })) };
}
const job = (events, name, ids, more = {}) => ({ label: name, kind: "ongoing", has: id => ids.has(id), pause: async id => { events.push(`pause ${name} ${id}`); }, resume: id => { events.push(`resume ${name} ${id}`); }, ...more });

test("a build that reaches into a farm or a protected area doesn't start", async () => {
  const t = setup(), bid = await t.base(); t.set("farming_farms", { list: [{ id: 1, name: "Carrots", corner1: { x: 90, y: 70, z: 95 }, corner2: { x: 103, y: 70, z: 104 } }] });
  await wait(3100);
  const r = await t.call("post", "/building/builds/:bid/start", { bid }, { bots: [1], agreed: true }); assert.equal(r.code, 409); assert.match(r.out.error, /reaches into Carrots/);
  const box = { x1: 0, y1: 60, z1: 0, x2: 9, y2: 69, z2: 9 }, area = (x, kind) => ({ name: "Home", kind, min: { x, y: 60, z: 0 }, max: { x: x + 5, y: 70, z: 5 } });
  const hit = (cfg, lights) => { t.set("farming_farms", { list: [] }); t.set("zones_config", cfg); return zones.overlaps(zones.areas(t.db), box, lights).length; };
  assert.equal(hit({ list: [area(12, "noEdit")] }), 1, "helper blocks would reach it"); assert.equal(hit({ list: [area(16, "noEdit")] }), 0); assert.equal(hit({ enabled: false, list: [area(2)] }), 0);
  assert.equal(hit({ list: [area(2, "noEdit")] }, true), 0, "torches asked for on purpose"); assert.equal(hit({ list: [area(2, "keepOut")] }, true), 1);
});

test("the first start shows what the build uses and asks; adding a bot later doesn't ask again", async () => {
  const t = setup(), bid = await t.base();
  const r = await t.call("post", "/building/builds/:bid/start", { bid }, { bots: [1] }); assert.equal(r.code, 409); assert.match(r.out.error, /what the build will use/);
  const b = await t.call("get", "/building/builds/:bid/before", { bid }); assert.equal(b.code, 200, b.out.error); assert.equal(b.out.agreed, false); assert.ok(b.out.uses.you.length > 3);
  assert.equal((await t.call("post", "/building/builds/:bid/start", { bid }, { bots: [1], agreed: true })).code, 200);
  assert.equal((await t.call("post", "/building/builds/:bid/start", { bid }, { bots: [2] })).code, 200);
});

test("a bot's own job waits while it builds, also over a restart, and goes on afterwards", async () => {
  const events = [], jobs = { fishing: job(events, "Fishing", new Set([1])), librarian: { label: "Librarian books", has: id => id === 2 } };
  const t = setup(jobs), bid = await t.base(), start = await t.call("post", "/building/builds/:bid/start", { bid }, { bots: [1, 2], agreed: true });
  assert.equal(start.out.result.started, 1); assert.match(start.out.result.refused[0], /bot2: it's busy with Librarian books/);
  await wait(10); assert.deepEqual([...new Set(events)], ["pause Fishing 1"]);
  events.length = 0; const again = setup({ fishing: jobs.fishing }, {}, t.db); await again.tick(); assert.deepEqual(events, ["pause Fishing 1"]);
  events.length = 0; await again.call("post", "/building/builds/:bid/stop", { bid }); await again.tick(); assert.deepEqual(events, ["resume Fishing 1"]);
  events.length = 0; await again.tick(); assert.deepEqual(events, [], "given back once");
});

test("a bot in the middle of a request starts when that is done; an Auto bot keeps its on-demand jobs", async () => {
  const events = []; let busy = true, paused = "fishing";
  const t = setup({ fishing: job(events, "Fishing", new Set([1])), crafting: { label: "Crafting", kind: "on-demand", has: id => id === 1 || id === 2 } }, { controller: { mode: id => id === 1 ? "auto" : "strict", busy: () => busy, pausedJob: () => paused, hold: () => false } });
  const bid = await t.base(), r = await t.call("post", "/building/builds/:bid/start", { bid }, { bots: [1, 2], agreed: true }); assert.match(r.out.result.refused[0], /bot2: it's busy with Crafting/);
  await t.tick(); assert.deepEqual(events, []); assert.equal(r.out.bots.find(b => b.id === 1).paused, true);
  busy = false; await t.tick(); assert.deepEqual(events, [], "the Controller hasn't given it back yet"); paused = null; await t.tick(); assert.deepEqual(events, ["pause Fishing 1"]);
});

test("crops are left alone unless the build may dig them up, but not what the plan grows", () => {
  const f = facts(reg), bp = new Blueprint(3, 4, 1); bp.set(0, 1, 0, "air"); bp.set(1, 1, 0, "sugar_cane"); bp.set(1, 2, 0, "air"); bp.set(2, 0, 0, "stone");
  const world = { "0,1,0": "sugar_cane", "0,0,0": "dirt", "1,1,0": "sugar_cane", "1,2,0": "sugar_cane", "2,0,0": "dirt" }, at = (x, y, z) => f.of(world[`${x},${y},${z}`] || "air");
  const make = crops => createProject({ id: 1, name: "t", bp, origin: { x: 0, y: 0, z: 0 }, crops, registry: reg });
  const p = make(false); assert.equal(p.guarded(at, [0, 1, 0])?.name, "sugar_cane"); assert.equal(p.guarded(at, [0, 0, 0])?.name, "sugar_cane", "the dirt it stands on"); assert.equal(p.guarded(at, [1, 2, 0]), null); assert.equal(p.guarded(at, [2, 0, 0]), null);
  assert.equal(make(true).guarded(at, [0, 1, 0]), null);
});

test("books are only used up when that is allowed", () => {
  let allow = false; const asked = [], sh = { storage: { stock: n => n === "chest" ? 4 : 0 }, crafting: { request: (i, n) => { asked.push(i); return { id: 1 }; }, orderStatus: () => null, preview: (l) => ({ made: l.map(x => x.name), take: { oak_planks: 90 }, missing: { book: 45 } }) } };
  const s = createSupplies({ registry: reg, shared: () => sh, useBooks: () => allow }), project = { id: 1, needs: () => [{ item: "bookshelf", count: 15 }] }, team = { carrying: new Map(), size: () => 1 };
  assert.match(s.order(project, team).stuck[0].how, /uses up books/); assert.deepEqual(asked, []);
  let u = s.preview([{ item: "bookshelf", count: 15 }, { item: "chest", count: 2 }]); assert.deepEqual([u.stock, u.craft, u.books], [[{ item: "chest", count: 2 }], [], 45]); assert.deepEqual(s.preview([{ item: "lectern", count: 2 }]).get, [], "never fetched from somebody's library"); assert.equal(u.you[0].item, "bookshelf");
  allow = true; u = s.preview([{ item: "bookshelf", count: 15 }]); assert.deepEqual(u.craft, [{ item: "bookshelf", count: 15 }]); assert.equal(u.from[0].item, "oak_planks");
  const s2 = createSupplies({ registry: reg, shared: () => sh, useBooks: () => allow }); s2.order(project, team); assert.deepEqual(asked, ["bookshelf"]);
});

test("several builders share what has to be mined, one stays, and nothing is mined twice", () => {
  const sh = { storage: { stock: () => 0 }, gathering: { collect() {}, canGather: n => n === "cobblestone" } }, s = createSupplies({ registry: reg, shared: () => sh });
  const project = { id: 1, needs: () => [{ item: "cobblestone", count: 600 }] }, team = { carrying: new Map(), size: () => 4 }; s.order(project, team);
  const a = s.jobFor(1, null, project, team), b = s.jobFor(2, null, project, team), c = s.jobFor(3, null, project, team);
  assert.equal(a.count + b.count + c.count, 600); assert.equal(s.jobFor(4, null, project, team), null);
  for (const j of [a, b, c]) s.done(j, { got: j.count }); s.order(project, team); assert.equal(s.jobFor(1, null, project, team), null, "still being sorted into storage");
  const t = createSupplies({ registry: reg, shared: () => sh }); t.order(project, team); assert.ok(t.jobFor(1, null, project, team, true)); assert.equal(t.jobFor(2, null, project, team, true), null, "one of four goes ahead");
});

test("builds from before 1.0.2 lose the /home build they came with, other commands stay", () => {
  const db = new Database(":memory:"); db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)");
  db.prepare("INSERT INTO settings VALUES('building_builds',?)").run(JSON.stringify({ next: 3, list: [{ id: 1, returnCommand: "/home build" }, { id: 2, returnCommand: "/warp x" }] }));
  const store = require("../src/store"), s = store.create(db); assert.deepEqual(s.builds().map(b => b.returnCommand), ["", "/warp x"]);
  s.set(1, { ...s.build(1), returnCommand: "/home build" }); assert.equal(store.create(db).build(1).returnCommand, "/home build", "typed in later: kept");
});

test("helper blocks nobody could reach are tried again when the build is started again", async () => {
  const t = setup(), bid = await t.base(), saved = JSON.parse(t.db.prepare("SELECT value FROM settings WHERE key='building_builds'").get().value);
  Object.assign(saved.list[0], { done: true, result: { leftover: 1, leftAt: [[101, 75, 101]] } }); t.set("building_builds", saved);
  const again = setup({}, {}, t.db); assert.equal((await again.call("post", "/building/builds/:bid/start", { bid }, { bots: [1], agreed: true })).code, 200);
  assert.deepEqual(JSON.parse(t.db.prepare("SELECT value FROM settings WHERE key=?").get(`building_temps_${bid}`).value), [[101, 75, 101]]);
});

test("a bot looks away from an enderman's eyes, and calls for its way back when it falls into the void", async () => {
  const { stares, watch } = require("../src/ender"), eye = { x: 0, y: 65.62, z: 0 };
  assert.equal(stares(eye, 0, 0, { x: 0, y: 65.62, z: -10 }), true, "yaw 0 is north"); assert.equal(stares(eye, Math.PI, 0, { x: 0, y: 65.62, z: -10 }), false); assert.equal(stares(eye, 0, 0, { x: 2, y: 65.62, z: -10 }), false); assert.equal(stares(eye, Math.PI / 2, 0, { x: -10, y: 65.62, z: 0 }), true, "west");
  const bot = Object.assign(new EventEmitter(), { said: [], chat(m) { this.said.push(m); }, entities: { 7: { name: "enderman", position: new Vec3(0, 63.07, -10) } }, inventory: { slots: [] }, entity: { position: new Vec3(0, 64, 0), velocity: new Vec3(0, 0, 0), onGround: true, eyeHeight: 1.62, yaw: 0, pitch: 0 } });
  const off = watch(bot, { at: () => ({ boxes: [] }), box: { x1: -5, x2: 5, y1: 60, y2: 70, z1: -5, z2: 5 }, back: () => "/home" }); bot.emit("physicsTick"); assert.equal(bot.entity.pitch, 0, "one glance is fine"); bot.emit("physicsTick"); assert.ok(bot.entity.pitch < -1);
  bot.entity.pitch = 0; bot.inventory.slots[5] = { name: "carved_pumpkin" }; for (let i = 0; i < 5; i++) bot.emit("physicsTick"); assert.equal(bot.entity.pitch, 0);
  const fall = y => { Object.assign(bot.entity, { onGround: false, position: new Vec3(0, y, 0), velocity: new Vec3(0, -1, 0) }); bot.emit("physicsTick"); };
  Object.assign(bot.entity, { onGround: true, position: new Vec3(900, 64, 0) }); bot.emit("physicsTick"); fall(50); fall(48); assert.deepEqual(bot.said, [], "it dropped somewhere else, before it was here");
  Object.assign(bot.entity, { onGround: true, position: new Vec3(0, 64, 0) }); bot.emit("physicsTick"); fall(58); fall(50); fall(48); assert.deepEqual(bot.said, ["/home"]); off(); assert.equal(bot.listenerCount("physicsTick"), 0);
});

test("a build that doesn't fit between the bottom and the top of the End is refused", async () => {
  const t = setup(), id = (await t.call("post", "/building/builds", {}, { name: "End", plan: { site: "end", rooms: [{ type: "endgrinder", options: {} }] } })).out.result.id;
  const at = async y => { const r = await t.call("put", "/building/builds/:bid", { bid: id }, { at: `100 ${y} 100` }); return r.out.builds[0].closed; };
  assert.equal(await at(100), null); assert.match(await at(240), /blocks lower/); assert.match(await at(-5), /blocks higher/);
});


test("a teleport that did nothing rests a minute for that bot only, a way that leads nowhere half an hour for all", async () => {
  const { createTravel } = require("../src/travel"), real = Date.now; let t = 1e6, works = false, gone = false; const sent = []; Date.now = () => t;
  const lib = () => ({ worldOf: b => b.world, missing: () => gone, teleportStill: async (b, cmd) => { sent.push(`${b.username} ${cmd}`); if (works) b.world = "overworld"; return works; }, findBlocks: () => [] });
  const travel = createTravel({ lib, scale: 1 }), bot = n => ({ username: n, world: "the_end", entity: { position: new Vec3(9000, 65, 9000), onGround: true }, inventory: { items: () => [] }, registry: { blocksByName: {} } }), a = bot("a"), b = bot("b"), memo = {}, s = { rtpCommand: "/rtp", returnWaitSeconds: 0 };
  const go = async (x, id) => { x.world = "the_end"; sent.length = 0; return (await travel.toOverworld(x, id, s, { memo })).ok; };
  try {
    assert.equal(await go(a, 1), false); assert.deepEqual(sent, ["a /rtp"]); assert.equal(await go(a, 1), false); assert.deepEqual(sent, [], "not again right away");
    works = true; assert.equal(await go(b, 2), true, "the other bots are free to use it"); t += 61000; works = false; assert.equal(await go(a, 1), false); assert.deepEqual(sent, ["a /rtp"]);
    t += 61000; works = true; assert.equal(await go(a, 1), false, "two minutes the second time"); t += 61000; assert.equal(await go(a, 1), true); works = false; await go(a, 1); t += 61000; works = true; assert.equal(await go(a, 1), true, "a success starts it over");
    works = false; gone = true; await go(a, 1); t += 20 * 60000; works = true; assert.equal(await go(b, 2), false, "a command the server doesn't have");
  } finally { Date.now = real; }
});
