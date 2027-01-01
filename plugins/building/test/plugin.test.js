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
  return { db, list, call, base, shared, tick: async () => { for (const t of timers) t(); await wait(20); }, set: (k, v) => db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(k, JSON.stringify(v)), connect: (id, bot) => connect.forEach(f => f(bot, { id })) };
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


test("a teleport that did nothing rests a minute for that bot only, a command the server lacks half an hour for all", async () => {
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

// one /rtp that stayed in the End kept seven bots waiting for half an hour, though it had just worked for another.
test("a way out that takes one bot nowhere stays open for the others, until several in a row got nowhere", async () => {
  const { createTravel } = require("../src/travel"), real = Date.now; let t = 1e6, mode = "nowhere"; const sent = []; Date.now = () => t;
  const lib = () => ({ worldOf: b => b.world, missing: () => false, teleportStill: async (b, cmd) => { sent.push(b.username); if (mode === "works") b.world = "overworld"; if (mode === "late") setTimeout(() => { b.world = "overworld"; }, 30); return mode !== "idle"; }, findBlocks: () => [] });
  const fast = createTravel({ lib, scale: 0.002 }), s = { rtpCommand: "/rtp", returnWaitSeconds: 0 }, memo = {}, bot = n => ({ username: `b${n}`, world: "the_end", entity: { position: new Vec3(9000, 65, 9000), onGround: true }, inventory: { items: () => [] }, registry: { blocksByName: {} } });
  const go = async (n, how, m = memo) => { mode = how; sent.length = 0; const r = await fast.toOverworld(bot(n), n, s, { memo: m }); return [r.ok, sent.length]; }, minute = 60000 * 0.002;
  try {
    assert.deepEqual(await go(1, "nowhere"), [false, 1]); assert.deepEqual(await go(1, "works"), [false, 0], "that bot waits"); assert.deepEqual(await go(2, "works"), [true, 1], "the others don't");
    for (const n of [3, 4]) assert.deepEqual(await go(n, "nowhere"), [false, 1]); assert.deepEqual(await go(5, "works"), [true, 1]); for (const n of [6, 7]) await go(n, "nowhere"); assert.deepEqual(await go(8, "works"), [true, 1], "a success in between starts the count again");
    for (let n = 20; n < 30; n++) assert.deepEqual(await go(n, "idle"), [false, 1], "a wait between two teleports says nothing about the way");
    for (const n of [30, 31, 32]) assert.deepEqual(await go(n, "nowhere"), [false, 1]); assert.deepEqual(await go(33, "works"), [false, 0], "three in a row: all wait"); t += 5.1 * minute; assert.deepEqual(await go(33, "works"), [true, 1], "but not for long");
    mode = "late"; assert.equal((await createTravel({ lib, scale: 0.05 }).toOverworld(bot(40), 40, s, {})).ok, true, "the new world came a moment later");
  } finally { Date.now = real; }
});

test("a room is added to a base that has been begun: asked first, then planned beside the rest, with its chests' jobs told", async () => {
  const t = setup(), bid = await t.base(), saved = JSON.parse(t.db.prepare("SELECT value FROM settings WHERE key='building_builds'").get().value); Object.assign(saved.list[0], { done: true, result: { leftover: 1, leftAt: [[101, 75, 101]] } }); t.set("building_builds", saved);
  const u = setup({}, {}, t.db), post = body => u.call("post", "/building/builds/:bid/room", { bid }, body), was = u.shared.building.rooms();
  const look = await post({ type: "storage", options: { length: 2 }, try: true }); assert.equal(look.code, 200, look.out.error); assert.ok(look.out.result.materials.find(m => m.item === "chest").count >= 20); assert.equal(u.shared.building.rooms().length, 1, "only looked");
  assert.equal((await post({ type: "nonsense" })).code, 400); assert.equal(u.shared.building.rooms().length, 1);
  const r = await post({ type: "storage", options: { length: 2 } }); assert.equal(r.code, 200, r.out.error); const b = r.out.builds[0]; assert.equal(b.done, false); assert.equal(b.plan.rooms.length, 2);
  const rooms = u.shared.building.rooms(), st = rooms.find(x => x.type === "storage"); assert.deepEqual(rooms.find(x => x.type === "bedroom").box, was[0].box, "stands where it stood");
  const jobs = {}; for (const c of st.chests) jobs[c.role] = (jobs[c.role] || 0) + 1; assert.deepEqual({ ...jobs, storage: 0 }, { dropoff: 6, trash: 2, bringto: 2, food: 2, storage: 0 }); assert.ok(st.chests.every(c => /left|right/.test(c.half)));
  // A name or a price limit saved on the page isn't a reason to plan the base anew.
  const size = b.size; const p = await u.call("put", "/building/builds/:bid", { bid }, { name: "Other", plan: b.plan }); assert.equal(p.code, 200, p.out.error); assert.deepEqual(p.out.builds[0].size, size); assert.deepEqual(u.shared.building.rooms().map(x => x.box), rooms.map(x => x.box));
  assert.equal((await u.shared.building.addRoom(bid, { type: "furnace", options: {} })).name, p.out.builds[0] && require("../src/rooms").ROOMS.furnace.label); assert.equal(u.shared.building.rooms().length, 3);
});

test("the page's list of tasks: every bot of the build, none of the others, and gone with the build", async () => {
  const t = setup(), bid = await t.base(); assert.equal((await t.call("get", "/building/builds/:bid/tasks", { bid: 99 })).code, 404);
  assert.equal((await t.call("post", "/building/builds/:bid/start", { bid }, { bots: [1, 2], agreed: true })).code, 200);
  const r = await t.call("get", "/building/builds/:bid/tasks", { bid }); assert.equal(r.code, 200, r.out.error); assert.deepEqual(r.out.bots.map(b => [b.name, b.working, b.now]), [["bot1", false, null], ["bot2", false, null]]); assert.deepEqual(r.out.rooms, []); assert.equal(r.out.stats.hour.changes, 0);
  await t.call("post", "/building/builds/:bid/stop", { bid }); await t.call("delete", "/building/builds/:bid", { bid }); assert.equal(t.db.prepare("SELECT value FROM settings WHERE key=?").get(`building_tasks_${bid}`).value, "null");
});

test("several cores: the tasks another thread saved are taken over, but not while its bots work here", async () => {
  const db = new Database(":memory:"), hooks = {}; db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)"); db.onOtherWrite = (k, fn) => { hooks[k] = fn; };
  const t = setup({}, {}, db), bid = await t.base(); await t.call("post", "/building/builds/:bid/start", { bid }, { bots: [1], agreed: true }); await t.call("get", "/building/builds/:bid/tasks", { bid });
  const at = Date.now() - 60000; t.set(`building_tasks_${bid}`, { bots: { 1: { last: [{ key: "x", text: "building the walls of the Bedroom", n: 3, at: at - 1000, end: at, why: "done", note: "" }], counts: [] } }, versions: {} }); hooks[`building_tasks_${bid}`]();
  assert.equal((await t.call("get", "/building/builds/:bid/tasks", { bid })).out.bots[0].before[0].text, "building the walls of the Bedroom");
});

test("a crew on its own gets a farm once it trades what grows there, and rooms of that kind that wait keep waiting", async () => {
  const t = setup(), bid = await t.base({ alone: true, later: ["pumpkin", "cactus"] }), db = () => JSON.parse(t.db.prepare("SELECT value FROM settings WHERE key='building_builds'").get().value).list[0];
  const saved = JSON.parse(t.db.prepare("SELECT value FROM settings WHERE key='building_builds'").get().value); saved.list[0].done = true; t.set("building_builds", saved); t.set("building_homes", { 1: { alone: true } });
  const u = setup({}, {}, t.db), types = () => u.shared.building.rooms().map(r => r.type); await u.tick(); assert.deepEqual(types(), ["bedroom"], "nobody trades anything");
  t.set("trading_config", { trades: [{ id: "p", inputItem: "pumpkin" }] }); t.set("trading_bots", { 2: { trades: ["p"] } }); await u.tick(); assert.deepEqual(types(), ["bedroom"], "a bot that isn't in the crew does");
  t.set("trading_bots", { 1: { trades: ["p"] } }); u.shared.otherThreads = { build: () => true, bot: () => false }; await u.tick(); assert.deepEqual(types(), ["bedroom"], "another thread looks after that base"); delete u.shared.otherThreads;
  await u.tick(); assert.deepEqual(types(), ["bedroom", "pumpkin"]); const b = db(); assert.deepEqual([b.done, b.later, b.grown], [false, ["pumpkin", "cactus"], ["pumpkin"]]); assert.equal(b.sooner.length, 1);
  await u.tick(); assert.equal(types().length, 2, "only one");
});

test("what the crew sells to the villagers in its hall counts too, without an Emerald trading job", async () => {
  const t = setup(), bid = await t.base({ alone: true }), saved = JSON.parse(t.db.prepare("SELECT value FROM settings WHERE key='building_builds'").get().value); saved.list[0].done = true; t.set("building_builds", saved); t.set("building_homes", { 1: { alone: true } });
  const u = setup({}, {}, t.db), types = () => u.shared.building.rooms().map(r => r.type), asked = []; u.shared.librarianReroll = { sells: () => { throw new Error("not ready"); } }; await u.tick(); assert.deepEqual(types(), ["bedroom"]);
  u.shared.librarianReroll.sells = id => { asked.push(id); return new Set(["potato", "pumpkin"]); }; await u.tick(); assert.deepEqual(types(), ["bedroom", "pumpkin"]); assert.equal(asked[0], bid);
});

test("a farm that was added by hand counts as the farm for that trade, and an older room of its kind stays on hold", async () => {
  const t = setup(), bid = await t.base({ alone: true, later: ["pumpkin"] }), db = () => JSON.parse(t.db.prepare("SELECT value FROM settings WHERE key='building_builds'").get().value).list[0];
  await t.shared.building.addRoom(bid, { type: "pumpkin", options: {} }); const saved = JSON.parse(t.db.prepare("SELECT value FROM settings WHERE key='building_builds'").get().value); saved.list[0].done = true; t.set("building_builds", saved); t.set("building_homes", { 1: { alone: true } });
  t.set("trading_config", { trades: [{ id: "p", inputItem: "pumpkin" }] }); t.set("trading_bots", { 1: { trades: ["p"] } }); const u = setup({}, {}, t.db); await u.tick();
  const b = db(); assert.deepEqual([b.later, b.grown, b.sooner.length], [["pumpkin"], ["pumpkin"], 1]); assert.equal(u.shared.building.rooms().filter(r => r.type === "pumpkin").length, 1);
});

test("a crew whose build is done but for the rooms on hold stays as it is, and goes on when there is something to build again", async () => {
  const t = setup(), bid = await t.base({ alone: true, later: ["cactus"] }), read = () => JSON.parse(t.db.prepare("SELECT value FROM settings WHERE key='building_builds'").get().value), db = () => read().list[0];
  const before = await t.call("post", "/building/builds/:bid/start", { bid }, { bots: [1, 2], agreed: true }); assert.equal(before.code, 200, before.out.error); await t.call("post", "/building/builds/:bid/stop", { bid });
  const saved = read(); Object.assign(saved.list[0], { done: true, crew: [1, 2], held: [{ g: 2, type: "cactus" }] }); t.set("building_builds", saved); t.set("building_homes", { 1: { alone: true } });
  const u = setup({}, {}, t.db), on = async () => (x => { assert.ok(x.out.builds, x.out.error); return x.out.builds; })(await u.call("get", "/building")).find(b => b.id === bid).bots; for (const id of [1, 2]) u.connect(id, Object.assign(new EventEmitter(), { username: `bot${id}`, entity: { position: new Vec3(100, 80, 100) }, entities: {}, inventory: { items: () => [], slots: [], emptySlotCount: () => 30 }, registry: reg, health: 20, food: 20, game: { dimension: "overworld" } }));
  await u.tick(); await u.tick(); assert.deepEqual(await on(), []); assert.equal(db().done, true, "started again though all that is left is on hold");
  const r = await u.call("put", "/building/builds/:bid", { bid }, { later: [] }); assert.equal(r.code, 200, r.out.error); assert.deepEqual(await on(), []); await u.tick();
  assert.deepEqual(await on(), [1], "only the one that still lives there"); assert.deepEqual([db().done, db().crew, db().held], [false, null, null]); await u.call("post", "/building/builds/:bid/stop", { bid }); await u.tick(); assert.deepEqual(await on(), [], "stopped by hand it stays stopped");
});
// one of eleven bots was building when the base got finished. It worked in the hall from then on, and nothing at the base went on.
test("everybody with a home at a base is its crew, also when only one that is busy now was building at the end; whoever lives elsewhere isn't", async () => {
  const t = setup(), bid = await t.base({ alone: true, later: ["cactus"] }), read = () => JSON.parse(t.db.prepare("SELECT value FROM settings WHERE key='building_builds'").get().value), db = () => read().list[0];
  assert.equal((await t.call("post", "/building/builds/:bid/start", { bid }, { bots: [2], agreed: true })).code, 200); await t.call("post", "/building/builds/:bid/stop", { bid });
  const saved = read(); Object.assign(saved.list[0], { done: true, crew: [2], held: [{ g: 2, type: "cactus" }] }); t.set("building_builds", saved); const at = { x: 101, y: 70, z: 101 }; t.set("building_homes", { 1: { alone: true, at }, 2: { alone: true, at }, 4: { alone: true, at: { x: 900, y: 70, z: 900 } }, 5: { alone: true, refused: "no" }, 6: { alone: false, at }, 7: { alone: true, at } });
  const hall = new Set([2, 7]), u = setup({ hall: job([], "Librarian hall", hall) }, {}, t.db); for (const id of [4, 5, 6, 7]) u.list.push({ id, name: `bot${id}`, state: { status: "offline" } }); const on = async () => (await u.call("get", "/building")).out.builds.find(b => b.id === bid).bots;
  for (const id of [1, 2, 4, 5, 6, 7]) u.connect(id, Object.assign(new EventEmitter(), { username: `bot${id}`, entity: { position: new Vec3(100, 80, 100) }, entities: {}, inventory: { items: () => [], slots: [], emptySlotCount: () => 30 }, registry: reg, health: 20, food: 20, game: { dimension: "overworld" } }));
  hall.add(1); assert.equal((await u.call("put", "/building/builds/:bid", { bid }, { later: [] })).code, 200); await u.tick(); assert.deepEqual(await on(), [], "all of them are busy"); assert.equal(db().done, true);
  hall.delete(1); await u.tick(); assert.deepEqual(await on(), [1]); assert.equal(db().done, false); assert.deepEqual([...db().away].sort(), [1, 2, 7], "the busy ones stay known"); await u.call("post", "/building/builds/:bid/stop", { bid });
});
test("a base that an older version finished with spots left out and a grinder in it is looked over once more, and only once", async () => {
  const t = setup(), plan = { rooms: [{ type: "endgrinder", options: {} }], site: "end" }, r0 = await t.call("post", "/building/builds", {}, { name: "End base", plan }), bid = r0.out.result.id; await t.call("put", "/building/builds/:bid", { bid }, { alone: true, at: "0 70 0", dimension: "the_end" });
  const before = await t.call("post", "/building/builds/:bid/start", { bid }, { bots: [1, 2], agreed: true }); assert.equal(before.code, 200, before.out.error); await t.call("post", "/building/builds/:bid/stop", { bid });
  const read = () => JSON.parse(t.db.prepare("SELECT value FROM settings WHERE key='building_builds'").get().value), db = () => read().list.find(b => b.id === bid);
  const run = async result => {
    const saved = read(); Object.assign(saved.list.find(b => b.id === bid), { done: true, crew: [1, 2], held: null, result }); t.set("building_builds", saved); t.set("building_homes", { 1: { alone: true } }); const u = setup({}, {}, t.db);
    u.connect(1, Object.assign(new EventEmitter(), { username: "bot1", entity: { position: new Vec3(300, 80, 300) }, entities: {}, inventory: { items: () => [], slots: [], emptySlotCount: () => 30 }, registry: reg, health: 20, food: 20, game: { dimension: "the_end" } })); await u.tick(); await u.tick();
    const done = db().done, rooms = (globalThis.TorikBotShared || u.shared)?.building?.rooms?.(bid); if (!done) await u.call("post", "/building/builds/:bid/stop", { bid }); return { done, rooms };
  };
  assert.equal((await run({ stuck: 0 })).done, true); const kept = await run({ stuck: 39, shaft: [1] }); assert.equal(kept.done, true, "this version left them out itself"); assert.ok(kept.rooms); assert.ok(!kept.rooms[0].done && !kept.rooms[0].stands, "and the grinder doesn't count"); assert.ok((await run({ stuck: 39, shaft: [] })).rooms[0].done); assert.equal((await run({ stuck: 39 })).done, false);
});
// eleven bots of an older base had to be taken off its storage by hand before they could build a new one.
test("a crew on its own takes a bot along that belongs to another base's storage, and never fetches there again", { timeout: 60000 }, async () => {
  const { setup } = require("./support/crew"), { Vec3 } = require("vec3"), old = { stock: () => 0, sources: () => [], refresh: async () => {} }, freed = []; let recs = [{ id: 2, name: "Old base", build: 99, storageBotId: 1, helpers: [], members: [1, 2] }], busy = true;
  const recOf = id => recs.find(r => r.members.includes(id)), t = await setup({ others: { storages: { of: id => recOf(id) ? old : null, idOf: id => recOf(id)?.id ?? null, list: () => recs }, gathering: { canGather: () => true, cancelCollect() {}, collect: async () => ({ ok: false, got: 0, message: "" }) },
    ownStorages: { free: (id, bid) => { if (busy && id === 1) return { ok: false, why: "it looks after the storage of Old base and is busy" }; freed.push([id, bid]); const kept = recOf(id)?.storageBotId === id; recs = recs.map(r => ({ ...r, members: r.members.filter(x => x !== id), storageBotId: r.storageBotId === id ? null : r.storageBotId })); return { ok: true, was: "Old base", kept }; } } } });
  try {
    t.ctx.bots.isStorageBot = id => id === 7 || recOf(id)?.storageBotId === id; const a = t.add(), b = t.add(); assert.deepEqual([a.id, b.id], [1, 2]); for (const x of [a, b]) { await t.enter(x.id, new Vec3(3.5, 65, 3.5), "the_end"); t.homes[x.name] = { at: new Vec3(3.5, 65, 3.5), world: "the_end" }; }
    const make = async alone => { const r = await t.call("post", "/building/builds", {}, { name: "New base", plan: { rooms: [{ type: "bedroom", options: {} }], site: "ground" } }), bid = r.out.result.id; await t.call("put", "/building/builds/:bid", { bid }, { returnWaitSeconds: 0, walkMax: 40, alone, gear: false, at: "-1 65 -1", dimension: "the_end" }); return bid; };
    const page = (await t.view()).bots.find(x => x.id === 1); assert.equal(page.why, null); assert.equal(page.keeps, "Old base");
    const shared = await make(false), no = await t.call("post", "/building/builds/:bid/start", { bid: shared }, { bots: [1], agreed: true }); assert.equal(no.code, 409); assert.match(no.out.error, /storage of Old base\. Give that work to another bot/);
    const bid = await make(true), wait = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: 1, bots: [2], count: 0, homesHere: true, agreed: true }); assert.notEqual(wait.code, 200); assert.match(wait.out.error, /busy/); busy = false;
    const go = await t.call("post", "/building/builds/:bid/crew", { bid }, { lead: 1, bots: [2], count: 0, homesHere: true, agreed: true }); assert.equal(go.code, 200, go.out.error); assert.ok(await t.until(() => freed.length === 2, 20000), JSON.stringify(freed)); assert.deepEqual(freed.map(f => f[0]).sort(), [1, 2]); assert.ok(freed.every(f => f[1] === bid));
    assert.ok(t.notes.some(n => /left Old base .*takes over the storage/.test(n)), t.notes.join("; "));
    recs = [{ id: 2, name: "Old base", build: 99, storageBotId: null, helpers: [], members: [1, 2] }]; await t.wait(2200); assert.equal(t.live.get(1).torikStorage(), null, "another base's storage isn't its own"); recs = [{ ...recs[0], build: bid }]; await t.wait(2200); assert.equal(t.live.get(1).torikStorage(), old);
  } finally { await t.close(); }
});
// the proxy of a running bot was changed. The new connection came before the old one's end, and the work stayed on the old one.
test("a bot that gets a new connection before the old one's end goes on building with the new one", async () => {
  const t = setup(), bid = await t.base(), used = { a: 0, b: 0 }, make = k => { const inventory = { items: () => [], slots: [], emptySlotCount: () => 30 }; return Object.defineProperty(Object.assign(new EventEmitter(), { username: "bot1", entity: { position: new Vec3(100, 80, 100) }, entities: {}, registry: reg, health: 20, food: 20, game: { dimension: "overworld" } }), "inventory", { get() { used[k]++; return inventory; } }); };
  const a = make("a"), b = make("b"); t.list[0].state.status = "online"; t.connect(1, a); assert.equal((await t.call("post", "/building/builds/:bid/start", { bid }, { bots: [1], agreed: true })).code, 200); await wait(1500);
  assert.ok(used.a > 0, "it began"); t.connect(1, b); await wait(300); const before = used.a; await wait(2500);
  assert.equal(used.a, before, "still works with the old connection"); assert.ok(used.b > 0, "the new connection does nothing"); a.emit("end"); await wait(300); assert.ok((await t.call("get", "/building")).out.bots.find(x => x.id === 1).work, "the old one's late end stopped the work");
  await t.call("post", "/building/builds/:bid/stop", { bid });
});
// after a restart with all builders stopped every room counted as unbuilt, so nobody harvested the fields.
test("after a restart any bot at a base looks what stands there, also when nobody builds; a finished one needs no look", async () => {
  const t = setup(), bid = await t.base(); assert.equal((await t.call("post", "/building/builds/:bid/start", { bid }, { bots: [1], agreed: true })).code, 200); await t.call("post", "/building/builds/:bid/stop", { bid });
  const u = setup({}, {}, t.db), b = (await u.call("get", "/building")).out.builds.find(x => x.id === bid), bp = require("../src/planner").build(b.plan, reg).rotated(b.turn), e = bp.middle || bp.entrance, o = [b.at.x - e.x, b.at.y - e.y, b.at.z - e.z], Block = require("prismarine-block")(reg), ids = bp.palette.map(w => w ? Block.fromProperties(w.name, w.props || {}, 0).stateId : 0), done = () => u.shared.building.rooms(bid).map(r => [r.done, !!r.stands]);
  let gone = null; const world = { getColumn: (cx, cz) => ({ getBlockStateId: v => { const x = cx * 16 + v.x - o[0], y = v.y - o[1], z = cz * 16 + v.z - o[2]; return x < 0 || y < 0 || z < 0 || x >= bp.sx || y >= bp.sy || z >= bp.sz || gone === bp.at(x, y, z) ? 0 : ids[bp.cells[bp.at(x, y, z)]] || 0; } }) };
  const bot = (x, dimension) => Object.assign(new EventEmitter(), { username: "somebody", world, entity: { position: new Vec3(x, 70, 100) }, entities: {}, inventory: { items: () => [], slots: [], emptySlotCount: () => 30 }, registry: reg, health: 20, food: 20, game: { dimension } });
  await u.tick(); assert.deepEqual(done(), [[false, false]], "nobody is there"); u.connect(2, bot(900, "overworld")); await u.tick(); assert.deepEqual(done(), [[false, false]], "too far off to see it"); u.connect(2, bot(101, "overworld")); await u.tick(); await wait(50); assert.deepEqual(done(), [[true, true]]); assert.deepEqual((await u.call("get", "/building")).out.builds[0].bots, [], "and nobody starts to build");
  const saved = JSON.parse(u.db.prepare("SELECT value FROM settings WHERE key='building_builds'").get().value); saved.list[0].done = true; u.set("building_builds", saved); const v = setup({}, {}, u.db); await v.tick(); assert.deepEqual(v.shared.building.rooms(bid).map(r => [r.done, !!r.stands]), [[true, true]], "finished: also with nobody there");
});

test("a finished End base from before gets the loading room over its enderman grinder, and the page says how the endermite is doing", async () => {
  const t = setup(), made = await t.call("post", "/building/builds", {}, { name: "End base", plan: { site: "end", floors: 4, rooms: [{ type: "storage", options: {} }, { type: "endgrinder", options: { loader: false } }] } }), bid = made.out.result.id, P = { bid };
  assert.equal((await t.call("put", "/building/builds/:bid", P, { at: "100 70 100" })).code, 200); const view = async () => (await t.call("get", "/building")).out.builds.find(b => b.id === bid); let v = await view(); assert.equal(v.lure.room, false); assert.equal(v.lure.on, true);
  const set = change => { const saved = JSON.parse(t.db.prepare("SELECT value FROM settings WHERE key='building_builds'").get().value); change(saved.list[0]); t.set("building_builds", saved); }; set(b => { b.done = true; b.agreed = "x"; delete b.plan.rooms.find(r => r.type === "endgrinder").options.loader; });
  const u = setup({}, {}, t.db), was = u.shared.building.rooms(), seen = async () => (await u.call("get", "/building")).out.builds.find(b => b.id === bid); const size = (await seen()).size;
  const r = await u.call("post", "/building/builds/:bid/endermite", P, { room: true }); assert.equal(r.code, 200, r.out.error); v = await seen(); assert.equal(v.lure.room, true); assert.equal(v.done, false, "the bots build it"); assert.equal(v.plan.rooms.find(r => r.type === "endgrinder").options.loader, true); assert.ok(v.size.blocks > size.blocks); assert.ok(v.size.y > size.y);
  assert.deepEqual(u.shared.building.rooms().map(x => x.box), was.map(x => x.box), "every room stays where it is"); assert.equal((await u.call("post", "/building/builds/:bid/endermite", P, { room: true })).code, 409, "only once");
  assert.equal((await u.call("post", "/building/builds/:bid/endermite", P, {})).code, 200); assert.equal((await u.call("put", "/building/builds/:bid", P, { endermite: false, endermiteName: "Mitey" })).code, 200); v = await seen(); assert.equal(v.lure.on, false); assert.equal(v.endermiteName, "Mitey"); assert.equal(v.lure.room, true);
  assert.equal((await u.call("delete", "/building/builds/:bid", P)).code, 200); assert.equal(t.db.prepare("SELECT value FROM settings WHERE key=?").get(`building_endermite_${bid}`)?.value ?? "null", "null");
});
// the crew had moved to a new base, and the old one got a loading room planned and stood there as unfinished.
test("a base its crew has moved away from gets nothing new, and what was planned for it is put off", async () => {
  const t = setup(), made = await t.call("post", "/building/builds", {}, { name: "Old base", plan: { site: "end", floors: 4, rooms: [{ type: "storage", options: {} }, { type: "endgrinder", options: { loader: false } }] } }), bid = made.out.result.id, P = { bid };
  assert.equal((await t.call("put", "/building/builds/:bid", P, { at: "100 70 100", alone: true })).code, 200); const read = () => JSON.parse(t.db.prepare("SELECT value FROM settings WHERE key='building_builds'").get().value), set = change => { const l = read(); change(l.list[0]); t.set("building_builds", l); };
  set(b => { b.done = true; b.agreed = "x"; b.crew = [1, 2]; b.result = { done: 9 }; delete b.plan.rooms.find(r => r.type === "endgrinder").options.loader; });
  const home = (x, z) => t.set("building_homes", { 1: { alone: true, at: { x, y: 70, z } }, 2: { alone: true, at: { x, y: 70, z } } }); home(900, 900); t.set("trading_config", { trades: [{ id: "p", inputItem: "pumpkin" }] }); t.set("trading_bots", { 1: { trades: ["p"] } });
  const u = setup({}, {}, t.db), seen = async () => (await u.call("get", "/building")).out.builds.find(b => b.id === bid), size = (await seen()).size.blocks; for (let k = 0; k < 3; k++) { await u.tick(); await wait(30); }
  let v = await seen(); assert.deepEqual([v.done, v.bots, v.size.blocks, v.lure.room, v.lure.left, v.plan.rooms.length], [true, [], size, false, true, 2]); assert.equal(read().list[0].grown, undefined);
  // The version before had added the room already.
  assert.equal((await u.call("post", "/building/builds/:bid/endermite", P, { room: true })).code, 200); set(b => { assert.equal(b.done, false); delete b.loaderAsked; }); const w = setup({}, {}, t.db), now = async () => (await w.call("get", "/building")).out.builds.find(b => b.id === bid);
  for (let k = 0; k < 2; k++) { await w.tick(); await wait(30); } v = await now(); assert.deepEqual([v.done, v.bots, v.lure.room, v.lure.left], [true, [], false, true]);
  home(101, 101); await w.tick(); await wait(30); v = await now(); assert.deepEqual([v.done, v.lure.room, v.lure.left], [false, true, false], "bots live there again");
});
