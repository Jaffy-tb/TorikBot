// A real bot in a small world: cutting, climbing, going home, selling, stopping and going on.
const test = require("node:test"), assert = require("node:assert");
const { createForest, tree, v } = require("./support/world");
const { loadPlugin, until } = require("./support/plugin");
const AXE = [36, "diamond_axe"], built = n => ["dirt", "cobblestone"].includes(n);
const noHome = { homeDump: { chestsNear: () => [], run: async () => { throw new Error("not expected"); } } };
async function start(t, world, plugin = {}) {
  const w = await createForest(world), p = loadPlugin({ shared: noHome, ...plugin });
  t.after(async () => { if (t.passed === false || process.env.SHOW) console.log(p.logs, p.lines, await p.work().catch(() => null), w.log.pos, w.log.chat); await p.close(); w.close(); });
  p.join(w.bot); if (!plugin.on) assert.equal((await p.call("POST", "/tree-harvester/1/start")).status, 200);
  return { w, p };
}

test("cuts the trees around it completely, and nothing else", { timeout: 120000 }, async t => {
  const { w, p } = await start(t, { items: [AXE], build: ({ set, fill }) => { tree(set, 14, 8); tree(set, 8, 16, { wood: "birch", height: 6 }); fill([0, 65, 0], [3, 67, 0], "oak_log"); } });
  await until(() => w.has("oak_log") + w.has("birch_log") === 11, 90000, "all the wood");
  assert.equal(w.logs(), 12, "the cabin wall still stands"); assert.ok(w.log.broken.every(n => /_(log|leaves)$/.test(n)), w.log.broken.join());
  await until(async () => (await p.work()).trees === 2, 5000, "the count");
});

test("builds up to the top of a tall tree and takes its steps away again", { timeout: 180000 }, async t => {
  const { w } = await start(t, { items: [AXE, [37, "dirt", 32]], build: ({ set }) => tree(set, 14, 8, { wood: "spruce", height: 18 }) });
  await until(() => w.logs() === 0 && w.log.pos.y < 66, 150000, "the whole tree");
  assert.ok(w.log.placed > 3, "it built up");
  await until(() => { for (let x = 0; x < 30; x++) for (let z = -6; z < 24; z++) for (let y = 65; y < 90; y++) if (built(w.get(x, y, z))) return false; return true; }, 20000, "its steps to be gone");
});

test("sees that an axe fells whole trees", { timeout: 60000 }, async t => {
  const { w, p } = await start(t, { feller: true, items: [AXE], build: ({ set }) => { tree(set, 14, 8, { height: 12 }); tree(set, 8, 18, { height: 12 }); } });
  await until(() => w.logs() === 0, 50000, "both trees");
  assert.ok(w.log.broken.length < 8, `cut ${w.log.broken}`); assert.equal((await p.work()).fells, true);
});

test("works by hand without an axe", { timeout: 60000 }, async t => {
  const { w, p } = await start(t, { build: ({ set }) => tree(set, 11, 8) });
  await until(() => w.has("oak_log") >= 2, 50000, "some wood"); assert.ok(p.lines.some(l => /by hand/.test(l.text)));
});

test("takes a full inventory home and goes on in the same forest", { timeout: 120000 }, async t => {
  const fill = Array.from({ length: 32 }, (_, i) => [9 + i, "oak_log", 64]).filter(([s]) => s !== 36), trips = []; let w;
  const homeDump = { chestsNear: () => [], run: async (id, bot, reason, o) => { trips.push(reason); let n = 0; w.slots.forEach((i, s) => { if (i && o.dump(i, s)) { n += i.count; w.slots[s] = null; } }); w.sendSlots(); await new Promise(r => setTimeout(r, 300)); return { stored: n, left: 0, message: "" }; } };
  w = await createForest({ items: [AXE, ...fill, [44, "oak_log", 64]], build: ({ set }) => { tree(set, 14, 8); } });
  const p = loadPlugin({ shared: { homeDump } }); t.after(async () => { await p.close(); w.close(); });
  p.join(w.bot); await p.call("POST", "/tree-harvester/1/start");
  await until(() => trips.length, 30000, "the trip"); assert.match(trips[0], /full/);
  assert.equal(w.slots[36].name, "diamond_axe");
  // The place it landed is now home, so in a real world it would leave first; here the trees are beside it.
  await until(() => w.logs() === 0, 60000, "the tree after the trip");
});

test("sells wood, and takes home what the server doesn't buy", { timeout: 90000 }, async t => {
  const trips = []; let w; const homeDump = { chestsNear: () => [], run: async (id, bot, reason, o) => { let n = 0; w.slots.forEach((i, s) => { if (i && o.dump(i, s)) { n += i.count; trips.push(i.name); w.slots[s] = null; } }); w.sendSlots(); await new Promise(r => setTimeout(r, 300)); return { stored: n, left: 0 }; } };
  const stacks = Array.from({ length: 34 }, (_, i) => [9 + i, i % 2 ? "oak_log" : "birch_log", 64]).filter(([s]) => s !== 36);
  w = await createForest({ buys: ["oak_log"], items: [AXE, ...stacks] });
  const p = loadPlugin({ shared: { homeDump }, settings: { output: "sell", freeSlots: 20 } }); t.after(async () => { await p.close(); w.close(); });
  p.join(w.bot); await p.call("POST", "/tree-harvester/1/start");
  await until(() => trips.length, 60000, "the trip"); assert.ok(trips.every(n => n === "birch_log")); assert.equal(w.sold.oak_log, stacks.filter(s => s[1] === "oak_log").length * 64);
  const view = (await p.call("GET", "/tree-harvester")).body; assert.deepEqual(view.refused, ["birch_log"]);
});

test("a server that stands still for 3 seconds never gets the axe", { timeout: 90000 }, async t => {
  const homeDump = { chestsNear: () => [], run: async () => ({ stored: 0 }) }, stacks = Array.from({ length: 17 }, (_, i) => [9 + i, "oak_log", 64]);
  const w = await createForest({ buys: ["oak_log", "diamond_axe"], stallOnSwap: 3000, items: [AXE, ...stacks] });
  const p = loadPlugin({ shared: { homeDump }, settings: { output: "sell", freeSlots: 20 } }); t.after(async () => { await p.close(); w.close(); });
  p.join(w.bot); await p.call("POST", "/tree-harvester/1/start"); await until(() => w.sold.diamond_axe || w.sold.oak_log === 17 * 64, 80000, "the sales");
  assert.deepEqual(w.sold, { oak_log: 17 * 64 }); assert.equal(w.has("diamond_axe"), 1);
});

test("near home it only cuts what it can reach, and builds nothing", { timeout: 60000 }, async t => {
  const { w, p } = await start(t, { items: [AXE, [37, "dirt", 32]], build: ({ set }) => tree(set, 14, 8, { wood: "spruce", height: 18 }) }, { shared: { homeDump: { chestsNear: () => [{ x: 8, y: 65, z: 20 }] } } });
  await until(() => w.log.broken.length >= 5, 40000, "the lowest logs"); await new Promise(r => setTimeout(r, 8000));
  assert.ok(!w.log.placed, "nothing placed"); assert.ok(w.log.broken.every(n => n === "spruce_log"), w.log.broken.join()); assert.ok(w.logs() > 5); assert.ok(await p.work());
});

test("a new start goes to a new place first, a resumed one doesn't", { timeout: 60000 }, async t => {
  const rtp = v(-30, 65, -30), world = { rtp, items: [AXE], build: ({ set }) => { tree(set, 14, 8); tree(set, -26, -30); } };
  const { w } = await start(t, world, { settings: { rtpCommand: "/rtp", radius: 24 } });
  await until(() => w.has("oak_log") >= 5, 50000, "the wood"); assert.equal(w.log.chat[0], "/rtp"); assert.equal(w.get(14, 65, 8), "oak_log"); assert.equal(w.get(-26, 65, -30), "air");
  const b = await start(t, world, { settings: { rtpCommand: "/rtp", radius: 24 }, on: { 1: true }, places: { 1: { forest: { x: 8, y: 65, z: 8, dimension: "overworld" } } } });
  await until(() => b.w.has("oak_log") >= 5, 30000, "the wood here"); assert.equal(b.w.get(14, 65, 8), "air"); assert.ok(b.w.log.chat.every(c => !/\d/.test(c)));
});

test("waits while Combat has the bot, and pauses and resumes for another job", { timeout: 90000 }, async t => {
  const { w, p } = await start(t, { items: [AXE], build: ({ set }) => { tree(set, 14, 8); tree(set, 8, 18); } });
  await until(() => w.log.broken.length >= 1, 30000, "the first log");
  w.bot.torikHold = { why: "test" }; await until(async () => (await p.work()).status === "waiting", 5000, "the wait");
  const n = w.log.broken.length; await new Promise(r => setTimeout(r, 2500)); assert.ok(w.log.broken.length <= n + 1);
  w.bot.torikHold = null; await until(() => w.log.broken.length > n + 1, 20000, "going on");
  const job = p.shared.jobs["tree-harvester"]; await job.pause(1); assert.equal(await p.work(), null); assert.equal(job.has(1), true);
  const m = w.log.broken.length; p.tick(); await new Promise(r => setTimeout(r, 1500)); assert.equal(w.log.broken.length, m);
  job.resume(1); await until(() => w.logs() === 0, 50000, "the rest");
});

test("stops at its log limit and takes the wood home", { timeout: 60000 }, async t => {
  const trips = []; const { p } = await start(t, { items: [AXE], build: ({ set }) => tree(set, 14, 8, { height: 6 }) }, { settings: { logLimit: 3 }, shared: { homeDump: { chestsNear: () => [], run: async (...a) => { trips.push(a[2]); return { stored: 3, left: 0 }; } } } });
  await until(() => !p.shared.jobs["tree-harvester"].has(1), 50000, "the end"); assert.equal(trips.length, 1); assert.ok(p.lines.some(l => /finished: cut 3 logs/.test(l.text)));
});

test("two bots share a forest: never at the same tree", { timeout: 90000 }, async t => {
  const build = ({ set }) => { tree(set, 14, 8); tree(set, 8, 18); }, a = await createForest({ items: [AXE], build }), b = await createForest({ items: [AXE], build });
  const p = loadPlugin({ shared: noHome, bots: [{ id: 1, name: "One" }, { id: 2, name: "Two" }] }); t.after(async () => { await p.close(); a.close(); b.close(); });
  p.join(a.bot, 1); p.join(b.bot, 2); await p.call("POST", "/tree-harvester/1/start"); await p.call("POST", "/tree-harvester/2/start");
  await until(() => a.log.broken.length && b.log.broken.length, 30000, "both cutting");
  assert.notEqual(a.get(14, 65, 8) === "air", b.get(14, 65, 8) === "air", "each has its own tree");
});

test("without any other plugin: fetches an axe and puts the wood away with core's stand-ins", { timeout: 90000 }, async t => {
  const Database = require("better-sqlite3"), { goals } = require("mineflayer-pathfinder"), standalone = require("../../../core/src/standalone");
  const put = Array(27).fill(null), take = Array(27).fill(null), db = new Database(":memory:"), shared = {};
  db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)");
  const wood = Array.from({ length: 34 }, (_, i) => [9 + i, "oak_log", 64]);
  const w = await createForest({ items: wood, chests: { "4,65,4": put, "4,65,12": take }, build: ({ set }) => { set(4, 65, 4, "chest"); set(4, 65, 12, "chest"); tree(set, 14, 8); } });
  take[3] = new w.Item(w.registry.itemsByName.iron_axe.id, 1);
  const bots = { list: () => [{ id: 1, name: "Tester" }], get: () => ({ getBot: () => w.bot }) };
  globalThis.TorikBotLib = require("./support/plugin").lib;
  const alone = standalone.start({ db, bots, goals, log() {}, uses: () => false, shared });
  alone.chests.add({ x: 4, y: 65, z: 4, use: "put" }); alone.chests.add({ x: 4, y: 65, z: 12, use: "take" });
  const p = loadPlugin({ shared, db }); t.after(async () => { if (process.env.SHOW) console.log(p.logs, p.lines); alone.stop(); await p.close(); w.close(); });
  p.join(w.bot); await p.call("POST", "/tree-harvester/1/start");
  await until(() => put.some(i => i?.name === "oak_log"), 40000, "wood in the chest");
  await until(() => w.has("iron_axe") === 1, 30000, "the axe");
});

test("finishes a tree after a restart in the middle of it, steps and all", { timeout: 120000 }, async t => {
  const { w, p } = await start(t, { items: [AXE, [37, "dirt", 32]], build: ({ set }) => tree(set, 14, 8, { wood: "spruce", height: 16 }) });
  await until(() => w.log.placed >= 4, 60000, "a few steps");
  const saved = p.db.prepare("SELECT value FROM settings WHERE key='tree_harvester_kept'").get().value; await p.plugin.shutdown();
  const steps = () => { let n = 0; for (let x = 0; x < 30; x++) for (let z = -6; z < 24; z++) for (let y = 65; y < 90; y++) if (built(w.get(x, y, z))) n++; return n; };
  assert.ok(steps() && w.logs()); w.teleport(v(4, 65, 8));
  const q = loadPlugin({ shared: noHome, on: { 1: true } }); t.after(() => q.close()); q.db.prepare("INSERT INTO settings VALUES('tree_harvester_kept',?)").run(saved);
  q.join(w.bot);
  await until(() => !w.logs() && !steps(), 80000, "the tree and the steps to be gone");
});

test("leaves trees in a protected area alone", { timeout: 60000 }, async t => {
  // The same way the Zones plugin does it: its rules are added when the pathfinder gets its movements.
  const inside = b => b.position.x >= 11 && b.position.x <= 17 && b.position.z >= 5 && b.position.z <= 11 ? 1000 : 0, w = await createForest({ items: [AXE], build: ({ set }) => { tree(set, 14, 8); tree(set, 8, 20); } });
  const pf = w.bot.pathfinder, give = pf.setMovements.bind(pf), done = new WeakSet();
  pf.setMovements = m => { if (!done.has(m)) { done.add(m); for (const k of ["exclusionAreasStep", "exclusionAreasBreak", "exclusionAreasPlace"]) m[k].push(inside); } give(m); };
  const p = loadPlugin({ shared: noHome }); t.after(async () => { await p.close(); w.close(); });
  p.join(w.bot); await p.call("POST", "/tree-harvester/1/start");
  await until(() => w.has("oak_log") >= 5, 40000, "the other tree"); await new Promise(r => setTimeout(r, 4000));
  assert.equal(w.logs(), 5); assert.equal(w.get(14, 65, 8), "oak_log");
});
