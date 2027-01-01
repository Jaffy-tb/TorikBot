// Food trips: known food first, one trip at a time, and a starving bot's job waits.
const test = require("node:test"), assert = require("node:assert"), { EventEmitter } = require("events"), { Vec3 } = require("vec3"), Database = require("better-sqlite3");
const md = require("minecraft-data")("26.1"), { goals } = require("mineflayer-pathfinder");
const store = require("../src/store"), { createRestock } = require("../src/restock"), plugin = require("../index");
const wait = ms => new Promise(r => setTimeout(r, ms)), it = (name, count, slot) => ({ name, count, slot, type: md.itemsByName[name].id, stackSize: 64 });
const cfg = (o = {}) => ({ ...store.DEFAULTS, source: "home", useStorage: true, ...o });

// A hall with chests in it. chests: [{ at: [x, y, z], items: { name: count }, row: { role, scanned } | null, half: [x, y, z] }]
function hall(chests, { food = 14, health = 20, walkMs = 20 } = {}) {
  const db = new Database(":memory:"); db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT); CREATE TABLE chests(id INTEGER PRIMARY KEY, x INT, y INT, z INT, role TEXT, name TEXT, detected_name TEXT, enabled INT, last_scanned_at TEXT); CREATE TABLE chest_contents(chest_id INT, slot INT, item_name TEXT, count INT)");
  const key = p => `${p.x},${p.y},${p.z}`, blocks = new Map(), opened = [], walks = { now: 0, most: 0, broken: 0 };
  chests.forEach((c, i) => {
    c.id = i + 1; c.slots = Object.entries(c.items || {}).map(([n, k], s) => it(n, k, s)); blocks.set(c.at.join(), { c, type: c.half ? "left" : "single" }); if (c.half) blocks.set(c.half.join(), { c, type: "right" });
    if (!c.row) return;
    const at = c.row.at || c.at; db.prepare("INSERT INTO chests VALUES(?,?,?,?,?,?,?,1,?)").run(c.id, ...at, c.row.role || "storage", c.name || `Chest ${c.id}`, null, c.row.scanned === false ? null : "2026-01-01");
    if (c.row.scanned !== false) for (const s of c.slots) db.prepare("INSERT INTO chest_contents VALUES(?,?,?,?)").run(c.id, s.slot, s.name, s.count);
  });
  const bot = new EventEmitter(), slots = Array(46).fill(null);
  Object.assign(bot, { registry: md, entity: { position: new Vec3(0, 64, 0), onGround: true, velocity: new Vec3(0, 0, 0), eyeHeight: 1.62 }, food, health, quickBarSlot: 0, currentWindow: null, world: null, ate: [], clearControlStates() {},
    inventory: { slots, items: () => slots.filter((s, i) => s && i >= 9), emptySlotCount: () => slots.slice(9, 45).filter(s => !s).length }, setQuickBarSlot: q => { bot.quickBarSlot = q; }, setControlState() {} });
  Object.defineProperty(bot, "heldItem", { get: () => slots[36 + bot.quickBarSlot] });
  bot.blockAt = p => { const b = blocks.get(key(p.floored())); return { name: b ? "chest" : "stone", position: p.floored(), getProperties: () => b ? { type: b.type, facing: "north" } : {} }; };
  bot.findBlocks = ({ maxDistance }) => [...blocks.keys()].map(k => new Vec3(...k.split(",").map(Number))).filter(p => p.distanceTo(bot.entity.position) <= maxDistance);
  let current = null;
  bot.pathfinder = { goal: null, setGoal(g) { if (current) { const c = current; current = null; walks.broken++; c(new Error("The goal was changed before it could be completed!")); } this.goal = g; },
    goto(g) { this.setGoal(g); walks.now++; walks.most = Math.max(walks.most, walks.now); return new Promise((ok, no) => { const over = e => { walks.now--; bot.pathfinder.goal = null; clearTimeout(t); e ? no(e) : ok(); }, t = setTimeout(() => { current = null; bot.entity.position = new Vec3(g.x + 1, g.y, g.z); over(); }, walkMs); current = over; }); }, isMoving: () => !!current };
  bot.openContainer = async b => {
    const c = blocks.get(key(b.position)).c; opened.push(c.id); await wait(5);
    const w = { inventoryStart: 27, inventoryEnd: 63, slots: Array(63).fill(null), selectedItem: null, chest: c }; for (const s of c.slots) w.slots[s.slot] = s; for (let i = 9; i < 45; i++) if (slots[i]) w.slots[i + 18] = { ...slots[i], slot: i + 18 };
    return bot.currentWindow = w;
  };
  bot.closeWindow = () => { const w = bot.currentWindow; if (!w) return; w.chest.slots = w.slots.slice(0, 27).filter(Boolean); for (let i = 9; i < 45; i++) slots[i] = w.slots[i + 18] ? { ...w.slots[i + 18], slot: i } : null; bot.currentWindow = null; };
  bot.clickWindow = async (slot, button, mode) => {
    const w = bot.currentWindow;
    if (mode === 2) { const a = slots[slot], b = slots[36 + button]; slots[slot] = b && { ...b, slot }; slots[36 + button] = a && { ...a, slot: 36 + button }; return; }
    if (mode === 1) { const to = w.slots.findIndex((s, i) => i >= 27 && !s); w.slots[to] = { ...w.slots[slot], slot: to }; w.slots[slot] = null; }
  };
  bot.consume = async () => { const h = bot.heldItem; bot.ate.push(h.name); bot.food = Math.min(20, bot.food + 8); if (--h.count < 1) slots[36 + bot.quickBarSlot] = null; };
  const storage = { sources: n => chests.filter(c => c.row && c.row.scanned !== false && (c.row.role || "storage") === "storage").flatMap(c => c.slots.filter(s => s.name === n).map(s => ({ count: s.count, chest: { ...db.prepare("SELECT * FROM chests WHERE id=?").get(c.id) } }))), reportContents() {} };
  return { db, bot, opened, walks, storage, shared: { storage, homeDump: { chestsNear: () => [1] } } };
}
const books = n => [...Array(n).keys()].map(i => ({ at: [(i % 8) * 2 - 8, 64, Math.floor(i / 8) * 2 + 3], items: { book: 5 }, row: {} }));

test("at home it goes to the Food chest a bit too far away, not through the chests around it", async () => {
  const h = hall([...books(30), { at: [78, 64, 0], items: { bread: 32 }, row: { role: "food" }, name: "Food" }], { food: 0, health: 1 });
  const r = createRestock({ db: h.db, shared: () => ({ storage: h.storage, homeDump: h.shared.homeDump }), goals });
  const res = await r.restock(h.bot, cfg(), { travel: false }); assert.equal(res.took, 32, res.message); assert.deepEqual(h.opened, [31]);
});
test("the order: Food chests, chests around home with food, storage, and last those nobody looked into, each once", async () => {
  const h = hall([...books(3), { at: [2, 64, 12], items: { cobblestone: 9 }, row: null, half: [3, 64, 12] }, { at: [4, 64, -4], items: { bread: 1 }, row: { role: "trades" } }, { at: [40, 64, 0], items: { bread: 1 }, row: {} }, { at: [20, 64, 0], items: {}, row: { role: "food" } }, { at: [30, 64, 0], items: { bread: 1 }, row: { role: "food" } },
    { at: [8, 64, 12], items: { bread: 2 }, row: { at: [7, 64, 12], scanned: false }, half: [9, 64, 12] }, { at: [-6, 64, -6], items: { bread: 9 }, row: { role: "dropoff" } }]);
  const r = createRestock({ db: h.db, shared: () => ({ storage: h.storage, homeDump: h.shared.homeDump }), goals });
  const near = r.homeContainers(h.bot, cfg()).map(c => [c.id, c.has]);
  assert.deepEqual(near.filter(([id]) => id).map(([id, has]) => [id, has]).sort((a, b) => a[0] - b[0]), [[5, "ready"]], "books hold none, the drop-off isn't for taking"); assert.equal(near.length, 3, "a double chest once");
  await r.restock(h.bot, cfg(), { travel: false }); assert.deepEqual(h.opened.slice(0, 4), [8, 7, 5, 6]); assert.equal(h.opened.length, 4, "with some food it doesn't search on");
  h.opened.length = 0; h.bot.inventory.slots.fill(null); h.bot.entity.position = new Vec3(0, 64, 0);
  const only = hall([{ at: [2, 64, 8], items: { cobblestone: 9 } }, { at: [4, 64, 8], items: {} }]), r2 = createRestock({ db: only.db, shared: () => only.shared, goals });
  await r2.restock(only.bot, cfg(), { travel: false }); assert.equal(only.opened.length, 2); await r2.restock(only.bot, cfg(), { travel: false }); assert.equal(only.opened.length, 2, "not all over again a minute later");
});

function start(h, shared = {}, set = {}) {
  const routes = {}, connects = [], notes = [], http = k => (p, f) => { routes[`${k} ${p}`] = f; }; h.db.prepare("INSERT INTO settings VALUES('autoeat_config',?)").run(JSON.stringify({ source: "home", useStorage: true, ...set }));
  globalThis.TorikBotShared = { ...h.shared, ...shared };
  plugin.init({ db: h.db, log() {}, bot: { goals }, status: { add() {} }, http: { get: http("get"), put: http("put"), post: http("post") }, bots: { list: () => [{ id: 1, name: "a", state: {} }], notify: (id, t) => notes.push(t), onConnect: f => connects.push(f), storageBotId: () => null } });
  return { notes, A: globalThis.TorikBotShared.autoeat, join: () => connects[0](h.bot, { id: 1, name: "a" }), end() { plugin.shutdown(); h.bot.emit("end"); delete globalThis.TorikBotShared; } };
}
const foodChest = (far = 78) => ({ at: [far, 64, 0], items: { bread: 32 }, row: { role: "food" }, name: "Food" });

test("a job's safePoint and Auto eat's own trip never run at once, whichever is first", async () => {
  for (const jobFirst of [true, false]) {
    const h = hall([...books(4), foodChest()], { food: 9, walkMs: 1500 }), s = start(h);
    try {
      s.join(); let p; if (jobFirst) { p = s.A.safePoint(h.bot); await wait(1300); } else { await wait(1200); assert.ok(h.walks.now, "its own trip started"); p = s.A.safePoint(h.bot); }
      await p; assert.equal(h.walks.broken, 0); assert.equal(h.walks.most, 1); assert.deepEqual(h.opened, [5]); assert.ok(h.bot.food >= 15, `ate: ${h.bot.food}`);
    } finally { s.end(); }
  }
});
test("starving in the middle of a run: the job waits, the bot gets food and eats, and the job goes on", async () => {
  const h = hall([...books(4), foodChest()], { food: 0, health: 1 }), log = [];
  const holdFor = async (id, fn) => { log.push("wait"); h.bot.currentWindow = null; h.bot.torikHold = new Promise(() => {}); h.bot.torikHoldMine = () => true; try { return await fn(); } finally { h.bot.torikHold = null; log.push(`go on at ${h.bot.food}`); } };
  const s = start(h, { combat: { holdFor }, jobs: { librarian: { label: "Librarian", has: () => true, dumpTrip: () => Promise.resolve({}) } } });
  // The job has a window open all the time, so there is never a quiet moment.
  const busy = setInterval(() => { if (!h.bot.torikHold) h.bot.currentWindow ||= { job: true }; }, 5); h.bot.currentWindow = { job: true };
  try { s.join(); await wait(16500); clearInterval(busy); assert.deepEqual(log, ["wait", "go on at 20"], s.notes.join("\n")); assert.deepEqual(h.opened, [5]); } finally { clearInterval(busy); s.end(); }
});
test("starving with food in its bag, but a window always open: the job waits for a bite", async () => {
  const h = hall([], { food: 2 }), log = []; h.bot.inventory.slots[36] = it("bread", 5, 36);
  const holdFor = async (id, fn) => { log.push("wait"); h.bot.currentWindow = null; try { return await fn(); } finally { log.push("go on"); } };
  const s = start(h, { combat: { holdFor } }); h.bot.currentWindow = { job: true };
  try { s.join(); await wait(6000); assert.deepEqual(h.bot.ate, []); await wait(5500); assert.deepEqual(log, ["wait", "go on"]); assert.ok(h.bot.ate.length >= 2 && h.bot.food >= 18); } finally { s.end(); }
});
test("without Combat & safety a job that asks for food between its steps gets it there, also from home", async () => {
  const h = hall([foodChest(150)], { food: 1, health: 3 }), s = start(h, { jobs: { librarian: { label: "Librarian", has: () => true, dumpTrip: () => Promise.resolve({}) } } });
  try {
    s.A.safePoint(h.bot); assert.equal(h.walks.now, 0, "not a bot of its own yet"); s.join();
    h.bot.food = 9; h.bot.health = 20; await s.A.safePoint(h.bot); assert.deepEqual(h.opened, [], "that far only when it starves"); h.bot.food = 1;
    await wait(1200); assert.equal(h.walks.most, 0, "no trip next to the job's own walks"); await s.A.safePoint(h.bot); assert.deepEqual(h.opened, [1]); assert.ok(h.bot.food >= 9);
  } finally { s.end(); }
});
