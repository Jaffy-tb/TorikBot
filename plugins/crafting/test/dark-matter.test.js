// Dark matter: a made-up condenser that does what the wiki says (it always builds the most valuable thing
// that everything inside can pay for), the real order queue, and a storage bot that sorts when told to.
const test = require("node:test"), assert = require("node:assert"), Database = require("better-sqlite3");
const { EventEmitter } = require("node:events"), { Vec3 } = require("vec3");
const reg = require("minecraft-data")("26.1");
const storeMod = require("../src/store"), C = require("../src/condenser"), { createWorker } = require("../src/worker");
const { fakeTable, makeItem } = require("./helpers");
const CI = require("../src/recipes").custom();
require("../src/core-lib").speed().wait = async () => {};
const { KEY: RED, DARK } = C, PICK = "projecte:red_matter_pickaxe";
const LADDER = [[RED, 466944], [DARK, 139264], ["netherite_ingot", 73728], ["netherite_scrap", 16384], ["diamond", 8192], ["gold_ingot", 2048], ["iron_ingot", 256], ["coal", 128]];
const WORTH = new Map([...LADDER, ["diamond_block", 73728], ["cobblestone", 1]]);
const is = (it, n) => !!it && (CI.isKey(n) ? CI.keyOf(it) === n : it.name === n && !CI.keyOf(it));
const count = (slots, n) => slots.reduce((a, it) => a + (is(it, n) ? it.count : 0), 0);

function world({ stock = { diamond_block: 640 }, keep = 0, state = { provenDark: true, proven: true }, inside = [], eager = false, yields = 1, works = true, ignore = 0, controller = null, titles = true, stored = 0, counted = false } = {}) {
  const db = new Database(":memory:"); db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)");
  const store = storeMod.create(db); store.setConfig({ botId: 1, condenser: { x: 9, y: 64, z: 9 }, condenserKeepBlocks: keep, table: { x: 3, y: 64, z: 0 }, clickDelayMs: 50 }); store.setCondenserState(state);
  const box = Array(54).fill(null), dump = Array(54).fill(null), chest = Array(54).fill(null), loads = []; let clock = 1e12, online = true;
  const add = (slots, n, c) => { while (c > 0) { const k = Math.min(64, c); slots[slots.findIndex(x => !x)] = makeItem(reg, n, k); c -= k; } };
  for (const [n, c] of Object.entries(stock)) add(chest, n, c);
  for (const [n, c] of inside) add(box, n, c);
  const items = () => box.reduce((a, it) => { for (const [n, v] of WORTH) if (is(it, n)) return a + v * it.count; return a; }, 0), total = () => items() + s.stored;
  const s = { store, box, dump, chest, loads, total, works, title: () => titles ? `${(counted ? total() : s.stored).toLocaleString("en-US")} EMC` : "Matter Condenser", most: 0, madeRed: 0, stored };
  function convert() {
    s.most = Math.max(s.most, total());
    if (!s.works || !items()) return;   // EMC without items does nothing until something goes in
    const before = count(box, RED); let t = total(); s.stored = 0; if (yields !== 1 && count(box, "diamond_block")) t = Math.floor(t * yields);
    for (let i = 0; i < 54; i++) for (const n of WORTH.keys()) if (is(box[i], n)) box[i] = null;
    for (const [n, v] of LADDER) { add(box, n, Math.floor(t / v)); t %= v; }
    s.madeRed += Math.max(0, count(box, RED) - before);
  }
  const bot = Object.assign(new EventEmitter(), { registry: reg, quickBarSlot: 0, entity: { position: new Vec3(0, 64, 0) }, inventory: { slots: Array(46).fill(null) }, currentWindow: null,
    supportFeature: f => f === "stateIdUsed", setQuickBarSlot() {}, blockAt: () => ({ name: "crafting_table" }),
    closeWindow(w) { bot.currentWindow = null; if (w.box) { const b = count(box, "diamond_block"); if (b > w.had) loads.push(b - w.had); convert(); } } });
  bot.inventory.slots[37] = makeItem(reg, "bread", 5);
  const storage = { version: 3, deliver() {}, hasHold: () => false, stock: n => count(chest, n), totals: n => count(chest, n) + count(dump, n),
    sources: n => count(chest, n) ? [{ chest: { id: 100, detected_name: "store", x: 4, y: 64, z: 4 }, count: count(chest, n) }] : [],
    reportContents: () => ({}), dropoffChest: () => ({ id: 7, detected_name: "dumpchest", x: -2, y: 64, z: 0 }), bringToChests: () => [] };
  globalThis.TorikBotShared = { storage, ...(controller ? { controller } : {}) };
  s.start = () => (s.worker = createWorker({ store, botOf: () => online ? bot : null, botName: () => "crafter", now: () => clock, pause: async (b, k, ms) => { clock += ms; await s.onPause?.(); },
    openWindow: (b, pos, what) => {
      const isBox = what === "Matter Condenser", own = isBox ? box : what === "dumpchest" ? dump : what === "crafting table" ? null : chest;
      const t = own ? fakeTable(reg, { inv: bot.inventory.slots, own, start: 54, type: "minecraft:generic_9x6", ignore }) : fakeTable(reg, { inv: bot.inventory.slots, start: 10 });
      t.w.title = isBox ? s.title() : what; t.w.box = isBox; t.w.had = count(box, "diamond_block");
      bot.clickWindow = async (...a) => { await t.bot.clickWindow(...a); if (isBox && eager) { const b = count(box, "diamond_block"); if (b > t.w.had) loads.push(b - t.w.had); convert(); t.w.had = 0; } };
      bot._syncWindow = t.bot._syncWindow; bot.currentWindow = t.w; return t.w;
    } }));
  s.start();
  // The storage bot sorts the dumpchest into storage.
  s.sort = () => { for (let i = 0; i < 54; i++) if (dump[i]) { chest[chest.findIndex(x => !x)] = dump[i]; dump[i] = null; } };
  s.all = n => count(chest, n) + count(dump, n);
  s.run = async (n = 1) => { for (let i = 0; i < n; i++) await s.worker.tick(); };
  s.go = async (item, c) => { const o = store.add(item, c); await s.run(); return store.order(o.id); };
  return s;
}

test("the numbers: 6 blocks at most, because 7 would become red matter", () => {
  const b = o => C.batchSize({ key: DARK, want: 100, spare: 1000, freeSlots: 30, proven: true, ...o });
  assert.deepEqual([b(), b({ proven: false }), b({ want: 1 }), b({ want: 2 }), b({ spare: 5 }), b({ spare: 1 })], [6, 2, 2, 4, 4, 0]);
  assert.ok(6 * 73728 < 466944 && 7 * 73728 >= 466944);
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(n => C.madeFrom(DARK, n)), [0, 1, 1, 2, 2, 3]);
  for (const n of [19, 38, 1710, 20, 1728]) assert.equal(C.redFor(n), Math.floor(n * 3 / 19));
});

test("what the title says", () => {
  for (const [t, n] of [["0 EMC", 0], ["442,368 EMC", 442368], ["442.368 EMC", 442368], ["24 576 EMC", 24576], ["1,234.5 EMC", 1234.5], ["24.6K EMC", 24600], ["3.2M EMC", 3200000], ["Matter Condenser", null]]) assert.equal(C.emcOf(t), n, t);
});

for (const eager of [false, true]) test(`7 dark matter for a kit, the first time: 2 blocks first, then 6 at a time (${eager ? "it works while the window is open" : "it works once the window is closed"})`, async () => {
  const s = world({ state: {}, eager }), o = await s.go(DARK, 7);
  assert.equal(o.status, "done", o.message); assert.equal(o.made, 7);
  assert.deepEqual(s.loads, [2, 6, 6]); assert.equal(s.madeRed, 0); assert.ok(s.most < 466944);
  assert.equal(count(s.dump, DARK), 7); assert.equal(count(s.chest, "diamond_block"), 640 - 14);
  assert.equal(s.box.filter(Boolean).length, 0, "nothing is left in it");
  const left = 14 * 73728 - 7 * 139264; assert.equal(count(s.dump, "diamond") * 8192 + count(s.dump, "netherite_scrap") * 16384, left, "the leftovers came along");
  const st = s.store.condenserState(); assert.equal(st.provenDark, true); assert.equal(st.proven, undefined, "red matter still does its own test batch"); assert.equal(st.pending, 0);
});

test("ignored clicks: still never too much at once", async () => {
  const s = world({ ignore: 0.25 }), o = await s.go(DARK, 5);
  assert.equal(o.status, "done", o.message); assert.equal(s.madeRed, 0); assert.ok(s.most < 466944); assert.equal(count(s.dump, DARK), 5);
});

test("what is inside already is taken out first, and dark matter there counts", async () => {
  const s = world({ inside: [[DARK, 2], ["diamond", 3], ["diamond_block", 1]] }), o = await s.go(DARK, 3);
  assert.equal(o.status, "done", o.message); assert.equal(s.madeRed, 0); assert.equal(count(s.dump, DARK), 3); assert.deepEqual(s.loads, [2]);
});

test("something inside whose value the bot doesn't know: no blocks go in, and it says why", async () => {
  const s = world(); s.onPause = () => { if (!s.box[53]) s.box[53] = makeItem(reg, "cobblestone", 64), s.works = false; };
  const o = await s.go(DARK, 3);
  assert.equal(o.status, "failed"); assert.match(o.message, /items whose EMC the bot doesn't know \(cobblestone\)/); assert.deepEqual(s.loads, []); assert.equal(s.all("diamond_block"), 640);
  assert.ok(!s.store.condenserState().stopped && !s.store.condenserState().stoppedDark);
});

test("EMC without items counts: smaller batches beside it, none when there's too much", async () => {
  const s = world({ stored: 300000 }), o = await s.go(DARK, 7);
  assert.equal(o.status, "done", o.message); assert.equal(s.madeRed, 0); assert.ok(s.most < 466944, `${s.most}`); assert.equal(s.loads[0], 2); assert.equal(count(s.dump, DARK) >= 7, true);
  const t = world({ stored: 320000 }), p = await t.go(DARK, 7);
  assert.equal(p.status, "failed"); assert.match(p.message, /isn't empty \(320,000 EMC inside\)/); assert.deepEqual(t.loads, []); assert.equal(t.all("diamond_block"), 640);
  const st = t.store.condenserState(); assert.ok(!st.stopped && !st.stoppedDark, "red matter may still go in");
});

test("every amount already inside, as EMC or as items: never a red matter from a dark matter batch", async () => {
  for (const counted of [false, true]) for (const eager of [false, true]) for (const state of [{}, { provenDark: true }]) for (const held of [0, 8191, 16384, 16385, 24576, 100000, 163839, 163840, 163841, 311296, 311297, 458752, 466943, 5e6]) {
    const s = world({ stored: held, eager, state, counted }), o = await s.go(DARK, 4);
    assert.equal(s.madeRed, 0, `${held} EMC`); if (s.loads.length) assert.ok(s.most < 466944, `${held}: ${s.most}`); assert.equal(o.status, held <= 311296 ? "done" : "failed", `${held}: ${o.message}`);
  }
  for (const inside of [[[DARK, 3]], [["diamond_block", 6]], [["netherite_ingot", 5], ["diamond", 7]], [[DARK, 2], ["diamond_block", 2]]]) {
    for (const counted of [false, true]) { const s = world({ inside, counted }), o = await s.go(DARK, 9); assert.equal(o.status, "done", o.message); assert.equal(s.madeRed, 0); assert.ok(s.most < 466944); }
  }
});

// Items that turn up after the bot emptied the condenser, right before the blocks go in.
async function late(items, o = {}, title = null) {
  const s = world(o); let put = 0, seen = null;
  s.onPause = () => { if (s.store.condenserState().phase === "loading" && put < 3 && s.box.every(x => !x)) { put++; let i = 0; for (const [n, c] of items) s.box[i++] = makeItem(reg, n, c); seen = s.title(); } };
  const r = await s.go(DARK, 3); assert.ok(put); assert.equal(s.madeRed, 0); if (s.loads.length) assert.ok(s.most < 466944, `${s.most}`);
  if (title) assert.equal(seen, title);
  return { s, r };
}
test("the title leaves the items out (4 netherite scrap, 0 EMC): both are added up", async () => {
  // Scraps alone: 65,536 leaves room for 4 blocks, not for 6 (6 would be 507,904).
  let { s, r } = await late([["netherite_scrap", 4]], {}, "0 EMC");
  assert.equal(r.status, "done", r.message); assert.ok(Math.max(...s.loads) <= 4, `${s.loads}`);
  // Stored EMC alone.
  s = world({ stored: 65536 }); r = await s.go(DARK, 3); assert.equal(r.status, "done", r.message); assert.equal(s.loads[0], 4); assert.equal(s.madeRed, 0);
  // Both: each leaves room for 2 blocks (at most 311,296), together they don't.
  ({ s, r } = await late([["netherite_ingot", 3]], { stored: 200000, works: false }, "200,000 EMC"));
  assert.equal(r.status, "failed"); assert.match(r.message, /isn't empty \(421,184 EMC inside\)/); assert.deepEqual(s.loads, []); assert.equal(s.all("diamond_block"), 640);
});

test("red matter doesn't care what is inside: whole batches beside stored EMC and scraps", async () => {
  const s = world({ stock: { diamond_block: 100 }, stored: 400000, inside: [["netherite_scrap", 4]] }), o = await s.go(RED, 6);
  assert.equal(o.status, "done", o.message); assert.deepEqual(s.loads, [38]); assert.ok(s.all(RED) >= 6);
});

test("a player puts something in between the look and the click: the blocks stay out", async () => {
  const s = world(); let put = false;
  s.onPause = () => { if (!put && s.store.condenserState().phase === "loading" && s.box.every(x => !x)) { put = true; for (let i = 0; i < 5; i++) s.box[i] = makeItem(reg, "netherite_ingot", 1); } };
  const o = await s.go(DARK, 3);
  assert.ok(put); assert.equal(o.status, "done", o.message); assert.equal(s.madeRed, 0); assert.ok(s.most < 466944, `${s.most}`);
});

test("a title without a number: nothing goes in", async () => {
  const a = world({ titles: false }), o = await a.go(DARK, 3); assert.equal(o.status, "failed"); assert.match(o.message, /doesn't show its EMC/); assert.deepEqual(a.loads, []);
});

test("less than it should give stops dark matter only; red matter goes on; red matter keeps its own state", async () => {
  const s = world({ state: { proven: true }, yields: 0.6 }), o = await s.go(DARK, 7);
  assert.equal(o.status, "failed"); assert.match(o.message, /2 diamond blocks gave 0 dark matter instead of 1/); assert.deepEqual(s.loads, [2]);
  const st = s.store.condenserState(); assert.ok(st.stoppedDark); assert.ok(!st.stopped); assert.ok(!st.provenDark);
  const o2 = await s.go(DARK, 1); assert.equal(o2.status, "failed"); assert.match(o2.message, /stopped/); assert.deepEqual(s.loads, [2]);
  const totals = () => 0, stock = () => 640, cfg = s.store.config();
  assert.equal(C.evaluate({ enabled: true, output: RED, target: 9 }, cfg, st, { stock, totals }).count, 9);
  assert.match(C.evaluate({ enabled: true, output: DARK, target: 9 }, cfg, st, { stock, totals }).note, /stopped/);
});

test("the kept diamond blocks stay, for orders and rules", async () => {
  const s = world({ stock: { diamond_block: 105 }, keep: 100 }), o = await s.go(DARK, 7);
  assert.equal(o.status, "failed"); assert.equal(o.made, 2); assert.match(o.message, /not enough diamond blocks to spare: 1 above the 100 kept, and it takes 2 for 1 dark matter/); assert.equal(s.all("diamond_block"), 101);
  const r = world({ stock: { diamond_block: 107 }, keep: 100 }); r.store.addRule({ type: "keep", output: DARK, target: 50 });
  await r.run(2); const q = r.store.orders()[0];
  assert.equal(q.item, DARK); assert.equal(q.status, "done", q.message); assert.equal(q.made, 3); assert.equal(count(r.chest, "diamond_block"), 101); r.sort(); r.worker.checkRulesNow(); await r.run();
  assert.match(Object.values(r.worker.ruleNotes())[0], /Has 3 of 50; waiting for diamond blocks/);
});

test("cancelled with blocks inside: it goes back for them, as dark matter", async () => {
  const s = world(); s.works = false;
  const o = s.store.add(DARK, 3); s.onPause = () => { if (s.loads.length) { s.worker.cancel(o.id); s.onPause = null; } };
  await s.run(); assert.equal(s.store.order(o.id).status, "cancelled"); assert.equal(s.store.condenserState().pending, 6);
  s.works = true; await s.run(3);
  const c = s.store.orders().find(x => s.store.ruleOf(x)?.type === "collect");
  assert.equal(c.item, DARK); assert.equal(c.status, "done", c.message); assert.equal(c.made, 3); assert.deepEqual(s.loads, [6]); assert.equal(count(s.dump, DARK), 3);
});

test("a red matter batch still inside when dark matter is ordered: finished and taken out first", async () => {
  const s = world({ inside: [["diamond_block", 19]], state: { proven: true, provenDark: true, pending: 19, phase: "loaded" } }), o = await s.go(DARK, 3);
  assert.equal(o.status, "done", o.message); assert.equal(count(s.dump, RED), 3); assert.equal(count(s.dump, DARK), 3); assert.deepEqual(s.loads, [6]);
});

// ---- Kits order red matter tools; what those lack is made on the way ----
const gear = { diamond_block: 640, [RED]: 100 };
const TOOLS = [["pickaxe", 2], ["axe", 2], ["shovel", 2], ["sword", 1]];
for (const withController of [false, true]) test(`a kit's tools without any dark matter (${withController ? "with" : "without"} the controller)`, async () => {
  const asked = [], controller = withController ? { version: 1, supply: a => { asked.push(a); return { requests: [], refused: a.items.map(([item]) => ({ item, reason: "no way to get it" })) }; }, status: () => [], acquire: async () => ({ release() {} }) } : null;
  const s = world({ stock: gear, state: {}, controller });
  const tools = TOOLS.map(([t]) => s.store.add(`projecte:red_matter_${t}`, 1, null, "kits"));
  for (let i = 0; i < 40 && tools.some(o => s.store.order(o.id).status !== "done"); i++) { await s.run(); s.sort(); }
  for (const o of tools) assert.equal(s.store.order(o.id).status, "done", s.store.order(o.id).message);
  for (const [t] of TOOLS) assert.equal(s.all(`projecte:red_matter_${t}`), 1, t);
  const made = s.store.orders().filter(o => o.item === DARK).reduce((a, o) => a + o.made, 0);
  assert.equal(made, 7, "just the 7 a kit takes"); assert.equal(s.all(DARK), 0); assert.equal(s.madeRed, 0); assert.deepEqual(asked, []);
});

test("tools that wait at the same time don't count the same dark matter: each asks once, for exactly what's short", async () => {
  for (const where of ["chest", "dump"]) for (const have of [1, 2, 3, 5]) {
    const s = world({ stock: gear }); s[where][50] = makeItem(reg, DARK, have);
    const tools = TOOLS.map(([t]) => s.store.add(`projecte:red_matter_${t}`, 1, null, "kits"));
    for (let i = 0; i < 40 && tools.some(o => s.store.order(o.id).status !== "done"); i++) { await s.run(); if (where === "chest" || i > 6) s.sort(); }
    for (const o of tools) assert.equal(s.store.order(o.id).status, "done", `${where} ${have}: ${s.store.order(o.id).message}`);
    const made = s.store.orders().filter(o => o.item === DARK), by = made.map(o => o.requester);
    assert.equal(made.reduce((a, o) => a + o.made, 0), 7 - have, `${where} ${have}`); assert.equal(s.all(DARK), 0); assert.equal(new Set(by).size, by.length, `${where} ${have}: one order asked twice (${by})`);
  }
});

test("other things missing too: the controller gets those, and a refusal there makes no dark matter", async () => {
  const asked = [], controller = { version: 1, supply: a => { asked.push(a.items); return { requests: [], refused: a.items.map(([item]) => ({ item, reason: "no way to get it" })) }; }, status: () => [], acquire: async () => ({ release() {} }) };
  const s = world({ stock: { diamond_block: 640 }, controller }), o = await s.go(PICK, 1);
  assert.equal(o.status, "failed"); assert.match(o.message, /Red Matter: no way to get it/); assert.deepEqual(asked, [[[RED, 3]]]); assert.equal(s.store.orders().length, 1);
});

test("cancelling the tool cancels its dark matter; a stopped condenser fails the tool with the reason", async () => {
  const s = world({ stock: gear }), o = s.store.add(PICK, 1, null, "kits"); await s.run();
  assert.equal(s.store.order(o.id).status, "waiting"); assert.match(s.store.order(o.id).message, /Missing 2 Dark Matter: making Dark Matter in the condenser \(order #2\)/);
  s.worker.dropOwn(o.id); assert.equal(s.store.order(2).status, "cancelled");
  const b = world({ stock: gear, state: { stoppedDark: "it gave less" } }), p = await b.go(PICK, 1);
  assert.equal(p.status, "failed"); assert.match(p.message, /missing 2 Dark Matter; the condenser is stopped: it gave less/);
});

test("dark matter still in the dumpchest counts: no more is made for it, however long sorting takes", async () => {
  const s = world({ stock: gear }), o = s.store.add(PICK, 1, null, "kits"); await s.run(3);
  assert.equal(count(s.dump, DARK), 2);
  for (let i = 0; i < 3; i++) { const w = s.store.waitOf(s.store.order(o.id)); s.store.update(o.id, { wait: { ...w, doneAt: 1 } }); await s.run(2); }
  assert.equal(s.store.orders().filter(x => x.item === DARK).length, 1); assert.equal(s.store.order(o.id).status, "waiting", s.store.order(o.id).message);
  s.sort(); await s.run(2); assert.equal(s.store.order(o.id).status, "done", s.store.order(o.id).message);
});

test("the condenser fails: so does the tool, unless dark matter turned up meanwhile; a restart keeps the link", async () => {
  const s = world({ stock: { diamond_block: 1, [RED]: 100 } }), o = s.store.add(PICK, 1, null, "kits"); await s.run(2); await s.run();
  assert.equal(s.store.order(o.id).status, "failed"); assert.match(s.store.order(o.id).message, /Dark Matter: .*not enough diamond blocks to spare/);
  const t = world({ stock: { diamond_block: 1, [RED]: 100 } }), p = t.store.add(PICK, 1, null, "kits"); await t.run(2);
  t.chest[50] = makeItem(reg, DARK, 5); t.start(); await t.run(2);
  assert.equal(t.store.order(p.id).status, "done", t.store.order(p.id).message);
});
