// Two storages side by side (storages/index.js), with the real storage plugin in both.
const { test, after } = require("node:test"); const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"); const { EventEmitter } = require("node:events");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "storages-")); process.env.DB_PATH = path.join(dir, "storage.db"); process.env.NODE_ENV = "test";
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const stub = (name, exports) => { const id = require.resolve(name); require.cache[id] = { id, filename: id, loaded: true, exports }; };
// Bots: 1 looks after the main storage, 2 works at the main base, 3 to 6 are the crew.
const hooks = [], vetoes = [], helperVetoes = [], providers = []; let elsewhere = () => false, helpers = [];
const mk = id => { const bot = Object.assign(new EventEmitter(), { username: `Bot${id}`, entity: { position: { x: id, y: 64, z: 0 } }, game: { dimension: id > 2 ? "the_end" : "overworld" }, inventory: { items: () => [], slots: [] }, blockAt: () => null, _client: new EventEmitter(), look() {} }); return { id, account: { name: `Bot${id}` }, online: true, getBot() { return this.online ? bot : null; }, getState() { return { id, name: `Bot${id}`, status: this.online ? "online" : "offline" }; }, resetSession() {} }; };
const sessions = new Map([1, 2, 3, 4, 5, 6].map(id => [id, mk(id)]));
const bots = { events: new EventEmitter(), get: id => sessions.get(Number(id)) || null, storageBotId: () => 1, storageHelperIds: () => helpers, storageBotIds: () => [1, ...helpers], isStorageBot: id => [1, ...helpers].includes(Number(id)), storageBot: () => sessions.get(1),
  list: () => [...sessions.values()].map(s => ({ id: s.id, name: s.account.name, storageBot: s.id === 1, state: s.getState() })), addStorageBotVeto: fn => vetoes.push(fn), addStorageHelperVeto: fn => helperVetoes.push(fn), onConnect: fn => hooks.push(fn), notify() {}, addRoleProvider: fn => providers.push(fn), rolesChanged() {}, setElsewhere: fn => { elsewhere = fn; } };
stub("../src/bot/bots", bots); stub("../src/bot/session", { goals: {} }); stub("../src/bot/movement-test", { busy: () => false }); stub("../src/bot/commands", { isNavigating: () => false });
const db = require("../src/database/database"), host = require("../src/plugins/host"), queue = require("../src/tasks/queue"), connection = require("../src/bot/connection"), cancellation = require("../src/tasks/cancellation"), home = require("../src/shared/home");
const lines = [], log = (level, message, details) => lines.push(`${level} ${message} ${details ? JSON.stringify(details) : ""}`);
const shared = globalThis.TorikBotShared = { speed: { mode: () => "fast", delay: (b, k, ms) => Math.min(ms, 5), report() {}, tuneMovements() {} } };
const pluginDir = path.resolve(__dirname, "../../plugins/storage");
const mainRouter = host.Router(), registry = host.createRegistry();
const core = { connection, bots, navigation: { navigate: async () => {}, ready: async () => {} }, cancellation, queue, db, log, settings: { ...require("../src/config/settings"), pluginPaths: [] }, router: mainRouter, registry, storageOff: false };
const { createStorages, TASKS_EACH } = require("../src/storages");
let storages = core.storages = createStorages({ core, host, dir, pluginDir }); shared.storages = storages.api;
const plugin = require(pluginDir); plugin.init(host.createContext("storage", core)); storages.start();
for (const s of sessions.values()) for (const fn of hooks) fn(s.getBot(), { id: s.id, name: s.account.name });
after(() => { storages.close(); for (const t of registry.timers) clearInterval(t); });
const mainApi = shared.storage, item = (name, count, slot = 0) => ({ name, count, slot, type: 1, stackSize: 64, displayName: name, metadata: 0, components: [], componentMap: new Map() });
const chest = (d, x, role) => { d.prepare("INSERT INTO chests(name,x,y,z,role) VALUES(?,?,64,0,?)").run(`chest ${x}`, x, role); return d.prepare("SELECT id FROM chests WHERE x=?").get(x).id; };
const until = async (what, ms = 3000) => { for (const end = Date.now() + ms; !what();) { if (Date.now() > end) throw new Error("timed out\n" + lines.slice(-8).join("\n")); await new Promise(r => setTimeout(r, 10)); } };

test("without another storage nothing changes", () => {
  assert.deepEqual(storages.list(), []); assert.equal(storages.api.of(2), null); assert.equal(storages.api.shared(2), shared); assert.equal(storages.api.db(2), db);
  assert.equal(storages.api.refuses(2), null); assert.equal(home._reset() ?? home.homeOf(sessions.get(2).getBot()), null);
  assert.equal(fs.readdirSync(dir).some(f => /^storage-/.test(f)), false); assert.equal(elsewhere(1), false);
  assert.deepEqual(providers.flatMap(fn => fn({ id: 2 }) ?? []), []); assert.ok(vetoes.every(v => !v(1, 2))); assert.ok(helperVetoes.every(v => !v(2, true)));
});

let end;
test("another storage has its own chests, items and tasks", async () => {
  const m = chest(db, 10, "storage"); mainApi.reportContents(m, [item("iron_ingot", 40)], { by: "test" }); chest(db, 11, "dropoff");
  db.prepare("INSERT INTO settings(key,value) VALUES('storage_sort_options',?)").run('{"perItem":true}');
  end = storages.make({ name: "End <base>", dimension: "minecraft:the_end", at: { x: 5, y: 60, z: 5 }, members: [3, 4, 5, 1] });
  assert.equal(end, 2); const st = storages.get(end), view = storages.list()[0];
  assert.equal(view.name, "End base"); assert.deepEqual(view.members, [3, 4, 5], "the main storage's bot can't join"); assert.equal(view.dimension, "end");
  assert.notEqual(st.api, mainApi); assert.equal(shared.storage, mainApi, "the main storage stays the one plugins find"); assert.equal(st.api.stock("iron_ingot"), 0); assert.equal(mainApi.stock("iron_ingot"), 40);
  assert.equal(st.db.prepare("SELECT value FROM settings WHERE key='storage_sort_options'").get().value, '{"perItem":true}');
  assert.equal(storages.api.of(3), null, "not ready yet"); assert.equal(storages.api.shared(3).storage.stock("iron_ingot"), 0, "but already apart"); assert.equal(storages.api.shared(3).speed, shared.speed);
  // The same coordinates in both worlds are two chests.
  const e = chest(st.db, 10, "storage"), d = chest(st.db, 11, "dropoff"); st.api.reportContents(e, [item("iron_ingot", 7), item("sand", 64, 1)], { by: "test" });
  storages.setReady(end); assert.equal(storages.api.of(3), st.api); assert.equal(storages.api.of(2), null);
  assert.equal(st.api.stock("iron_ingot"), 7); assert.equal(mainApi.stock("iron_ingot"), 40); assert.equal(mainApi.stock("sand"), 0); assert.equal(mainApi.totals("sand"), 0);
  assert.equal(st.api.dropoffChest(sessions.get(3).getBot()).id, d); assert.equal(storages.api.db(3).prepare("SELECT COUNT(*) AS n FROM chests").get().n, 2);
});

test("its storage bot does its tasks, the main storage bot does the others", async () => {
  const st = storages.get(end); st.queue.pauseAutomation(); queue.pauseAutomation();
  assert.throws(() => storages.setStorageBot(end, 2), /doesn't belong/); storages.setStorageBot(end, 4);
  const ran = [], who = name => async (p, task) => { ran.push(`${name}:${task.id}:${name === "end" ? st.conn.getBot().username : connection.getBot().username}`); await new Promise(r => setTimeout(r, 30)); return {}; };
  queue.register("probe", who("main")); st.queue.register("probe", who("end"));
  const a = queue.enqueue("probe", {}), b = st.queue.enqueue("probe", {}); assert.ok(b.id > 2 * TASKS_EACH && a.id < TASKS_EACH); assert.equal(storages.forTask(b.id), st); assert.equal(storages.forTask(a.id), null);
  await until(() => ran.length === 2); assert.deepEqual(ran.sort(), [`end:${b.id}:Bot4`, `main:${a.id}:Bot1`].sort());
  await until(() => !queue.anyBusy() && !st.queue.anyBusy());
  assert.ok(queue.list().every(t => t.id < TASKS_EACH) && st.queue.list().every(t => t.id > TASKS_EACH));
  assert.equal(st.conn.getBot().username, "Bot4"); assert.equal(connection.getBot().username, "Bot1");
  const others = host.createContext("combat", core); assert.equal(others.bots.isStorageBot(4), true); assert.equal(others.bots.storageBotId(), 1); assert.equal(others.bots.isStorageBot(3), false);
  assert.equal(host.createContext("storage", core).bots.isStorageBot(4), false, "the main storage plugin only counts its own bots"); assert.equal(shared.jobs.storage.has(4), true);
  assert.deepEqual(providers.flatMap(fn => fn({ id: 4 }) ?? []), ["storage"]);
});

test("cancelling a task of one storage leaves the other's alone", async () => {
  const st = storages.get(end), stopped = []; let go = true;
  const slow = name => async () => { try { while (go) { await cancellation.sleep(5); cancellation.check(); } } catch (e) { stopped.push(name); throw e; } return {}; };
  queue.register("slow", slow("main")); st.queue.register("slow", slow("end")); const a = queue.enqueue("slow", {}), b = st.queue.enqueue("slow", {});
  await until(() => queue.busy(1) && st.queue.busy(4)); assert.equal(queue.cancel(b.id).cancelled, false); st.queue.cancelAll();
  await until(() => !st.queue.anyBusy()); assert.deepEqual(stopped, ["end"]); assert.equal(queue.busy(1), true); go = false; await until(() => !queue.anyBusy());
  assert.equal(db.prepare("SELECT status FROM tasks WHERE id=?").get(a.id).status, "completed"); assert.equal(st.db.prepare("SELECT status FROM tasks WHERE id=?").get(b.id).status, "cancelled");
});

test("its bots can't work for the main storage, and their home is their own", () => {
  assert.match(vetoes.map(v => v(1, 3)).find(Boolean), /End base/); assert.match(helperVetoes.map(v => v(3, true)).find(Boolean), /End base/); assert.equal(elsewhere(3), true);
  assert.match(storages.api.refuses(3), /storage of its own/); assert.equal(storages.api.refuses(2), null);
  assert.deepEqual(home.homeOf(sessions.get(3).getBot()), { x: 11, y: 64, z: 0 }); assert.equal(storages.api.idOfBot(sessions.get(3).getBot()), 3);
});

test("a bot never takes from or puts into the other storage, whatever a plugin hands it", async () => {
  const CH = require("../src/shared/trade/chests"), crew = sessions.get(3).getBot(), st = storages.get(end); crew.inventory.items = () => [item("sand", 5)];
  const opts = { api: mainApi, item: "iron_ingot", need: 5, goals: {}, walk: async () => { throw new Error("walked"); } };
  assert.deepEqual(await CH.takeFromNetwork(crew, opts), { got: 0, problems: ["this bot belongs to another storage"] }); assert.equal((await CH.putIntoNetwork(crew, { ...opts, pick: () => true })).stored, 0);
  const near = []; crew.findBlocks = () => { near.push(1); return []; }; const r = await CH.withNamedChest(crew, { name: "dumpchest", known: [{ x: 11, y: 64, z: 0 }], search: 1, goals: {}, walk: async () => {} }, () => ({})); assert.deepEqual(near, [], "never looks for the main dump chest"); assert.match(r.problems[0], /Drop-Off chest of this bot's storage/);
  assert.deepEqual(storages.api.dumpOf(3).putChests().map(c => c.x), [11]); assert.equal(storages.api.dumpOf(2), null); assert.equal(storages.api.dumpOf(3).accepts(crew, { x: 11, y: 64, z: 0 }), true); assert.equal(st.api.dropoffChest(crew).x, 11);
  assert.equal(storages.api.shared(3).crafting, undefined); shared.jobs.kits = { has: () => false }; assert.equal(storages.api.shared(3).jobs.kits, undefined); assert.ok(storages.api.shared(3).jobs.storage); delete shared.jobs.kits; crew.inventory.items = () => [];
});

test("the dashboard gets the storage it asks for", async t => {
  const app = require("express")(); app.use(require("express").json()); app.use("/api", storages.middleware); require("../src/storages/routes").register(app, { storages, bots, log }); app.get("/api/tasks", (q, r) => r.json(queue.list())); app.use("/api", mainRouter);
  const server = app.listen(0); await new Promise(r => server.once("listening", r)); t.after(() => server.close());
  const get = async (url, storage, options = {}) => { const r = await fetch(`http://127.0.0.1:${server.address().port}/api/${url}`, { ...options, headers: { "content-type": "application/json", ...(storage ? { "x-torik-storage": String(storage) } : {}) } }); return { status: r.status, body: await r.json() }; };
  const names = async s => (await get("items", s)).body.items.map(i => [i.item_name, i.quantity ?? i.count ?? i.total]).map(x => x[0]).sort();
  assert.deepEqual(await names(), ["iron_ingot"]); assert.deepEqual(await names(end), ["iron_ingot", "sand"]);
  assert.ok((await get("tasks", end)).body.every(x => x.id > TASKS_EACH)); assert.ok((await get("tasks")).body.every(x => x.id < TASKS_EACH));
  assert.equal((await get("status", end)).body.bot.name, "Bot4"); assert.equal((await get("items", 99)).status, 410);
  assert.equal((await get("storages")).body.storages[0].storageBotId, 4);
  assert.equal((await get("bots/6/storage-of", null, { method: "PUT", body: JSON.stringify({ storage: end }) })).body.storages[0].members.includes(6), true);
  assert.equal((await get("bots/6/storage-of", null, { method: "PUT", body: '{"storage":"main"}' })).body.storages[0].members.includes(6), false);
  assert.equal((await get("bots/1/storage-of", null, { method: "PUT", body: JSON.stringify({ storage: end }) })).status, 400);
});

test("it is still there after a restart, and forgetting it gives its bots back", () => {
  storages.close(); const again = createStorages({ core: { ...core }, host, dir, pluginDir }); again.start();
  assert.equal(again.api.of(3).stock("sand"), 64); assert.equal(again.list()[0].storageBotId, 4);
  again.remove(end); assert.deepEqual(again.list(), []); assert.equal(again.api.of(3), null); assert.equal(again.api.shared(3), shared); assert.equal(mainApi.stock("iron_ingot"), 40);
  assert.equal(again.make({ name: "Next" }), end + 1, "a number is never used twice"); again.remove(end + 1); again.close();
});

// ---- a crew that builds on its own gets its storage by itself (plugins/storage/src/plugin/own-storages.js) ----
const own = require(path.join(pluginDir, "src/plugin/own-storages"));
// A storage room like Base building makes it: double chests 3 high along two walls, both halves listed.
function room(over = {}) {
  const chests = []; for (const [z, facing] of [[0, "south"], [6, "north"]]) for (let y = 70; y < 73; y++) for (let x = 0; x < 8; x++) chests.push({ x, y, z, name: "chest", facing });
  return { build: 7, dimension: "the_end", name: "Storage room", type: "storage", done: false, box: { x1: -1, y1: 69, z1: -1, x2: 8, y2: 74, z2: 7 }, door: { x: 9, y: 70, z: 3 }, chests, ...over };
}
function builder(over = {}) {
  const b = { crewIds: [3, 4, 5], alone: true, list: [room()], released: [], kept: [] };
  const crew = id => id === 7 ? { name: "Base 1", bots: [...b.crewIds], alone: b.alone, dimension: "the_end" } : null; crew.keepAlone = id => b.kept.push(id);
  shared.building = { rooms: () => b.list, crew, release: (id, why) => { b.released.push([id, why]); b.crewIds = b.crewIds.filter(x => x !== id); return true; }, ...over };
  return b;
}
const at = (id, x, y, z) => { sessions.get(id).getBot().entity.position = { x, y, z }; };
const setup = () => { const o = own.create({ storages, shared: () => shared, log, bots: { live: id => sessions.get(id)?.getBot() || null, ids: () => [...sessions.keys()], notify() {}, nameOf: id => `Bot${id}` } }); return { ...o, check: () => o.run(true) }; };

test("both halves of a double chest are one chest, and the ones by the door get the special parts", () => {
  const list = own.roles(own.pairs(room().chests), room().door); assert.equal(list.length, 24); assert.ok(list.every(c => c.halves.length === 2 && Math.abs(c.halves[0].x - c.halves[1].x) === 1 && c.halves[0].z === c.halves[1].z));
  assert.deepEqual(list.slice(0, 5).map(c => c.role), ["dropoff", "dropoff", "bringto", "food", "storage"]); assert.ok(list.slice(0, 4).every(c => c.halves.some(h => h.x === 7)));
  const turned = own.pairs(room().chests.map(c => ({ ...c, x: c.z, z: c.x, facing: c.facing === "south" ? "east" : "west" }))); assert.equal(turned.length, 24); assert.ok(turned.every(c => c.halves.length === 2));
  assert.equal(own.pairs([{ x: 0, y: 0, z: 0, name: "barrel", facing: "up" }, { x: 1, y: 0, z: 0, name: "barrel", facing: "up" }]).length, 2);
});

test("a build whose crew isn't on its own changes nothing", async () => {
  storages = core.storages = createStorages({ core, host, dir, pluginDir }); shared.storages = storages.api; storages.start(); after(() => storages.close());
  const b = builder(); b.alone = false; b.list[0].done = true; await setup().check(); assert.deepEqual(storages.list(), []); assert.deepEqual(b.released, []);
});

test("the crew is cut off at once; when the room stands its nearest bot becomes the storage bot", async () => {
  const b = builder(), s = setup(), before = mainApi.stock("iron_ingot"); at(3, 50, 70, 3); at(4, 12, 70, 3); at(5, 80, 70, 3);
  await s.check(); const [one] = storages.list(); assert.equal(one.name, "Base 1"); assert.deepEqual(one.members, [3, 4, 5]); assert.equal(one.ready, false); assert.equal(storages.api.of(3), null); assert.equal(storages.api.shared(3).storage.stock("iron_ingot"), 0);
  await s.check(); assert.equal(storages.list().length, 1); assert.deepEqual(b.released, []);
  b.list[0].done = true; sessions.get(4).online = false; await s.check();   // the nearest one is offline
  const st = storages.get(one.id); assert.equal(storages.list()[0].storageBotId, 3); assert.deepEqual(b.released.map(r => r[0]), [3]); assert.deepEqual(b.kept, [3]); assert.equal(storages.list()[0].ready, true);
  const roles = Object.fromEntries(st.db.prepare("SELECT role,COUNT(*) AS n FROM chests GROUP BY role").all().map(r => [r.role, r.n])); assert.deepEqual(roles, { dropoff: 2, bringto: 1, food: 1, storage: 20 });
  assert.ok(st.queue.active().some(t => t.type === "scan_all")); assert.equal(storages.api.of(5), st.api); assert.equal(mainApi.stock("iron_ingot"), before); assert.equal(db.prepare("SELECT COUNT(*) AS n FROM chests").get().n, 2);
  st.db.prepare("UPDATE chests SET role='storage' WHERE role='food'").run(); await s.check(); await setup().check();
  assert.equal(st.db.prepare("SELECT COUNT(*) AS n FROM chests WHERE role='food'").get().n, 0, "changes by hand stay"); assert.equal(st.db.prepare("SELECT COUNT(*) AS n FROM chests").get().n, 24); assert.equal(b.released.length, 1);
  assert.deepEqual(storages.list()[0].members.sort(), [3, 4, 5], "the storage bot stays a member after it left the build"); sessions.get(4).online = true;
});

test("a second storage room is added to the same storage; a bot that joins the crew joins it too", async () => {
  const b = builder(), s = setup(), st = storages.get(storages.list()[0].id); b.crewIds = [4, 5, 6]; b.list[0].done = true;
  b.list.push(room({ done: true, box: { x1: 99, y1: 69, z1: -1, x2: 108, y2: 74, z2: 7 }, door: { x: 109, y: 70, z: 3 }, chests: room().chests.map(c => ({ ...c, x: c.x + 100 })) }));
  await s.check(); assert.equal(st.db.prepare("SELECT COUNT(*) AS n FROM chests").get().n, 48); assert.equal(st.db.prepare("SELECT COUNT(*) AS n FROM chests WHERE role='dropoff'").get().n, 2); assert.ok(storages.list()[0].members.includes(6)); assert.deepEqual(b.released, []);
});

test("when its storage bot is deleted, another one of the crew takes over", async () => {
  const b = builder(), s = setup(); b.crewIds = [4, 5]; b.list[0].done = true; const id = storages.list()[0].id, st = storages.get(id); st.queue.cancelAll(); await until(() => !st.queue.anyBusy());
  sessions.delete(3); await s.check(); const now = storages.list()[0]; assert.equal(now.storageBotId, 4); assert.deepEqual(b.released.map(r => r[0]), [4]); assert.equal(st.conn.getBot().username, "Bot4");
});

test("a bot that can't leave the build yet isn't used until it can", async () => {
  const b = builder(), s = setup(); storages.remove(storages.list()[0].id); b.list[0].done = true; let may = false; const leave = shared.building.release; shared.building.release = (id, why) => may && leave(id, why);
  const homes = []; let cut = 0; shared.building.crew.saveHome = async (id, { interrupted }) => { if (!cut++) { const was = storages.get(storages.list()[0].id).queue, busy = was.anyBusy; was.anyBusy = () => true; try { assert.equal(interrupted(), true); } finally { was.anyBusy = busy; } return false; } homes.push(id); return true; };
  b.crewIds = [4, 5]; await s.check(); assert.equal(storages.list()[0].storageBotId, null); assert.equal(storages.api.of(5), null); may = true; await s.check(); const now = storages.list()[0], st = storages.get(now.id); assert.notEqual(now.storageBotId, null);
  // Once it stands in the room with nothing to do, its home is saved there, one time.
  st.queue.cancelAll(); await until(() => !st.queue.anyBusy()); const bot = sessions.get(now.storageBotId).getBot(); bot.entity.onGround = true; at(now.storageBotId, 30, 70, 3); await s.check(); assert.deepEqual(homes, [], "not outside"); at(now.storageBotId, 4.5, 70, 3.5); await s.check(); assert.equal(cut, 1); assert.deepEqual(homes, [], "a task came in between");
  const clock = Date.now; Date.now = () => clock() + 16000; try { await s.check(); await s.check(); } finally { Date.now = clock; } assert.deepEqual(homes, [now.storageBotId], "tried again soon, saved once");
});

test("a build that was finished before anybody looked still gets its storage", async () => {
  const b = builder(), s = setup(); storages.remove(storages.list()[0].id); b.crewIds = []; b.list[0].done = true; await s.check(); assert.deepEqual(storages.list(), []);
  for (const id of [4, 5]) { sessions.get(id).getBot().torikAlone = () => true; at(id, 12, 70, 3); } at(5, 900, 70, 3); await s.check(); assert.deepEqual(storages.list()[0].members, [4], "the one far away belongs somewhere else"); assert.equal(storages.list()[0].storageBotId, 4);
  at(5, 14, 70, 3); await s.check(); assert.deepEqual(storages.list()[0].members, [4, 5], "one that comes online later joins too");
});

test("a room whose plan says what each chest does: names, a trash chest with its rules, also as a second room", async () => {
  const b = builder(), s = setup(), was = storages.get(storages.list()[0].id); was.queue.cancelAll(); await until(() => !was.queue.anyBusy()); storages.remove(storages.list()[0].id); at(4, 12, 70, 3); at(5, 14, 70, 3); b.crewIds = [4, 5]; b.list[0].done = true; await s.check(); const st = storages.get(storages.list()[0].id), count = () => Object.fromEntries(st.db.prepare("SELECT role,COUNT(*) AS n FROM chests GROUP BY role").all().map(r => [r.role, r.n]));
  assert.deepEqual(count(), { bringto: 1, dropoff: 2, food: 1, storage: 20 });
  // Blocks of chests side by side, facing north: the half on the lower x is the left one.
  const jobs = ["dropoff", "dropoff", "trash", "dropoff", "bringto", "food"], chests = []; let n = 0; for (let z = 0; z < 4; z++) for (let y = 70; y < 72; y++) for (let x = 200; x < 204; x += 2) { const role = jobs[n++] || "storage"; chests.push({ x, y, z, name: "chest", facing: "north", half: "left", role }, { x: x + 1, y, z, name: "chest", facing: "north", half: "right", role }); }
  assert.ok(own.pairs(chests).every(c => c.halves.length === 2 && c.halves[0].x === c.x && c.halves[1].x === c.x + 1)); assert.equal(own.pairs(chests).length, 16);
  const south = own.pairs([{ x: 5, y: 1, z: 0, name: "chest", facing: "south", half: "left", role: "food" }, { x: 4, y: 1, z: 0, name: "chest", facing: "south", half: "right", role: "food" }]); assert.deepEqual(south.map(c => [c.x, c.halves.length]), [[4, 2]]);
  b.list.push(room({ done: true, box: { x1: 199, y1: 69, z1: -1, x2: 208, y2: 74, z2: 7 }, door: { x: 209, y: 70, z: 3 }, chests })); await s.check();
  assert.deepEqual(count(), { bringto: 2, dropoff: 5, food: 2, ignore: 1, storage: 30 }); const names = st.db.prepare("SELECT name,role,id FROM chests WHERE name NOT LIKE 'Auto %' ORDER BY id").all(); assert.deepEqual(names.map(c => c.name), ["Dump chest", "Dump chest 2", "Trash", "Dump chest 3", "Output chest", "Food chest"]);
  const rules = JSON.parse(st.db.prepare("SELECT value FROM settings WHERE key='storage_trash'").get().value); assert.equal(rules.enabled, true); assert.equal(rules.chestId, names[2].id); assert.ok(rules.rules.some(r => r.name === "cobblestone" && r.keep > 0));
  assert.equal(db.prepare("SELECT value FROM settings WHERE key='storage_trash'").get(), undefined, "the main storage's rules stay as they are");
  await s.check(); assert.equal(st.db.prepare("SELECT COUNT(*) AS n FROM chests").get().n, 40);
});

test("the crew goes to a new base: its storage bot too, at once, and nobody uses the old base's chests any more", async () => {
  const b = builder(), s = setup(), old = storages.list().find(x => x.build === 7) || (b.list[0].done = true, await s.check(), storages.list()[0]), keeper = old.storageBotId, st = storages.get(old.id); assert.notEqual(keeper, null); assert.ok(storages.api.of(5));
  b.crewIds = []; const crew = shared.building.crew; shared.building.crew = Object.assign(id => id === 8 ? { name: "Base 2", bots: [keeper, 5], alone: true, dimension: "the_end" } : crew(id), { keepAlone() {} }); b.list = [room({ build: 8 })];
  // Asked by Base building before the bot starts: refused in plain words while a task runs, else done.
  const busy = st.queue.anyBusy; st.queue.anyBusy = () => true; try { assert.match(s.free(keeper, 8).why, /looks after the storage of .* busy/); } finally { st.queue.anyBusy = busy; } assert.deepEqual(s.free(keeper, 7), { ok: true, was: null }, "its own base's");
  st.queue.cancelAll(); await until(() => !st.queue.anyBusy()); await s.check(); const next = storages.list().find(x => x.build === 8); assert.deepEqual([...next.members].sort(), [keeper, 5].sort()); assert.equal(storages.list().find(x => x.build === 7).storageBotId, null); assert.equal(storages.api.of(5), null, "the new one has no chests yet");
  assert.deepEqual(s.free(5, 9), { ok: true, was: next.name, kept: false }); assert.equal(storages.api.idOf(5), null); assert.deepEqual(s.free(5, 9), { ok: true, was: null });
});

test("a storage room that is shut is used with the chests that stand, and gets the rest later", async () => {
  const b = builder(), s = setup(); for (const x of storages.list()) { const st = storages.get(x.id); st.queue.cancelAll(); await until(() => !st.queue.anyBusy()); storages.remove(x.id); } b.crewIds = [4, 5]; at(4, 12, 70, 3); at(5, 40, 70, 3); sessions.get(4).getBot().inventory.emptySlotCount = () => 2;
  const jobs = ["dropoff", "dropoff", "trash", "dropoff", "bringto", "food"], all = []; let n = 0; for (let z = 0; z < 6; z++) for (let y = 70; y < 72; y++) for (let x = 0; x < 4; x += 2) { const role = z < 4 ? "storage" : jobs[n++] || "storage"; all.push({ x, y, z, name: "chest", facing: "north", half: "left", role }, { x: x + 1, y, z, name: "chest", facing: "north", half: "right", role }); }
  b.list[0] = room({ chests: all, standing: [] }); await s.check(); const id = storages.list()[0].id, st = storages.get(id), count = () => Object.fromEntries(st.db.prepare("SELECT role,COUNT(*) AS n FROM chests GROUP BY role").all().map(r => [r.role, r.n]));
  assert.deepEqual(count(), {}, "not shut yet"); b.list[0] = { ...b.list[0], ready: true, standing: all.slice(0, 16) }; await s.check();
  assert.deepEqual(count(), { dropoff: 2, storage: 6 }); assert.equal(storages.list()[0].storageBotId, 5, "not the one with a full bag"); assert.ok(storages.api.of(4).dropoffChest(sessions.get(4).getBot()));
  b.list[0] = { ...b.list[0], standing: all.slice(0, 20) }; await s.check(); assert.deepEqual(count(), { dropoff: 2, storage: 6 }, "not one by one");
  const clock = Date.now; Date.now = () => clock() + 11 * 60000; try { await s.check(); } finally { Date.now = clock; } assert.deepEqual(count(), { dropoff: 2, storage: 8 });
  st.db.prepare("DELETE FROM chests WHERE id=(SELECT id FROM chests WHERE role='storage' LIMIT 1)").run(); b.list[0] = { ...b.list[0], ready: undefined, done: true }; await s.check(); assert.equal(Object.values(count()).reduce((a, c) => a + c, 0), 23, "one taken off by hand stays off"); assert.equal(count().food, 1); assert.equal(count().dropoff, 5);
  await s.check(); assert.equal(Object.values(count()).reduce((a, c) => a + c, 0), 23); delete sessions.get(4).getBot().inventory.emptySlotCount;
});

// Farming and Base kit ask which storage belongs to a base. Their tests had a stand-in that answered, the real one didn't: no crew
// ever harvested its fields.
test("plugins find the storage of a base by its build, and Farming the crew that harvests there", async () => {
  const { Vec3 } = require("vec3"), sid = storages.make({ name: "Fields", dimension: "the_end", build: 77 }), started = [], cells = {};
  storages.join(sid, [6]); assert.equal(storages.api.forBuild(77), sid); assert.equal(storages.api.forBuild(78), null); chest(storages.get(sid).db, 20, "dropoff"); storages.setReady(sid);
  for (let x = 0; x <= 10; x++) for (let z = 0; z <= 10; z++) { const soil = x % 10 && z % 10; cells[`${x},65,${z}`] = soil ? "farmland" : "stone"; if (soil) cells[`${x},66,${z}`] = "potatoes"; }
  const names = ["air", "stone", "farmland", "potatoes"], bot = sessions.get(6).getBot(), was = { blockAt: bot.blockAt, registry: bot.registry, at: bot.entity.position }; Object.assign(bot, { registry: { blocksByName: Object.fromEntries(names.map((name, id) => [name, { id }])) }, blockAt: p => ({ name: cells[`${p.x},${p.y},${p.z}`] || "air", getProperties: () => ({ age: 7 }) }) }); bot.entity.position = new Vec3(5, 66, 12); bot.inventory.emptySlotCount = () => 20;
  const all = Object.keys(cells).filter(k => cells[k] === "potatoes" || cells[k] === "farmland").map(k => new Vec3(...k.split(",").map(Number)));
  const farms = require("../../plugins/farming/src/base-farms").create({ live: id => sessions.get(id)?.getBot(), finder: () => () => all, runner: o => ({ start: () => started.push(o.id), stop() {} }),
    shared: () => ({ storages: storages.api, jobs: {}, building: { crew: () => ({ alone: true, bots: [6] }), rooms: () => [{ build: 77, type: "crops", name: "Crop farm", done: true, dimension: "the_end", box: { x1: 0, y1: 64, z1: 0, x2: 10, y2: 68, z2: 10 } }] } }) });
  farms.check(); await new Promise(r => setTimeout(r, 10)); assert.equal(farms.view()[0]?.plants, 81); assert.deepEqual(started, [6]); farms.stop();
  Object.assign(bot, { blockAt: was.blockAt, registry: was.registry }); bot.entity.position = was.at; storages.leave(6); storages.remove(sid);
});
