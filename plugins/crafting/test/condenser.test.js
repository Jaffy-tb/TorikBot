// Red matter orders: a fake Matter Condenser that converts when its window is closed.
const test = require("node:test");
const assert = require("node:assert");
const { Vec3 } = require("vec3");
const reg = require("minecraft-data")("26.1");
const { createWorker } = require("../src/worker");
const C = require("../src/condenser");
const { fakeTable, makeItem } = require("./helpers");
// No real pauses: the condenser's own waits run on a fake clock (setup), clicks go at once.
require("../src/core-lib").speed().wait = async () => {};
const RED = "projecte:red_matter";
const matter = (id, count) => makeItem(reg, "paper", count, { components: [{ type: "custom_data", data: { PublicBukkitValues: { "oraxen:id": id } } }, { type: "item_model", data: `oraxen:${id}` }] });

function setup({ blocks = 0, keep = 0, state = { proven: true }, inside = [], convert = "all", rules = [], ignore = 0, role = null, title = "0 EMC", inv = {}, red = 0, emcTitles = 0, swapWindow = false, timerEvery = 0, reopens = 0, lateItems = false, haunted = false } = {}) {
  let clock = 1e12;
  const box = Array(54).fill(null); inside.forEach((it, i) => { box[i] = it; });
  const dump = Array(54).fill(null), stores = [];
  for (let left = blocks; left > 0;) { const s = Array(54).fill(null); for (let i = 0; i < 54 && left > 0; i++) { const n = Math.min(64, left); s[i] = makeItem(reg, "diamond_block", n); left -= n; } stores.push({ id: 100 + stores.length, detected_name: `store${stores.length}`, x: 4, y: 64, z: 4, slots: s }); }
  const cond = { x: 9, y: 64, z: 9 }, loads = []; let alive = true, closes = 0, bank = 0;
  const cnt = (arr, f) => arr.reduce((n, x) => n + (x && f(x) ? x.count : 0), 0), isB = x => x.name === "diamond_block";
  const maxSeen = { blocks: 0, used: 0 };
  function convertBox() {
    closes++;
    maxSeen.blocks = Math.max(maxSeen.blocks, cnt(box, isB)); maxSeen.used = Math.max(maxSeen.used, box.filter(Boolean).length);
    if (convert === "none") return;
    let budget = convert === "all" ? Infinity : convert;   // blocks used per look
    for (let i = 0; i < 54; i++) if (box[i] && isB(box[i]) && budget > 0) { const n = Math.min(budget, box[i].count); budget -= n; bank += n * 73728 * (convert === "poor" ? 0.5 : 1); box[i].count -= n; if (!box[i].count) box[i] = null; }
    if (convert === "poor") { for (let i = 0; i < 54; i++) if (box[i] && isB(box[i])) { bank += box[i].count * 36864; box[i] = null; } }
    let n = Math.floor(bank / 466944); bank -= n * 466944;
    for (let i = 0; i < 54 && n; i++) { const it = box[i]; if (it && it.components?.[1]?.data === "oraxen:red_matter" && it.count < 64) { const k = Math.min(n, 64 - it.count); it.count += k; n -= k; } else if (!it) { const k = Math.min(n, 64); box[i] = matter("red_matter", k); n -= k; } }
  }
  const { EventEmitter } = require("node:events"); const relogs = [], away = []; let pauses = 0, left = reopens, near = true;
  const bot = Object.assign(new EventEmitter(), { registry: reg, quickBarSlot: 0, entity: { position: new Vec3(0, 64, 0) }, inventory: { slots: Array(46).fill(null) }, currentWindow: null,
    supportFeature: f => f === "stateIdUsed", setQuickBarSlot() {}, pathfinder: { setGoal() {}, goto: async g => { away.push(g.r); near = false; } }, clearControlStates() {}, blockAt: () => ({ name: "chest" }),
    closeWindow(w) { bot.currentWindow = null; if (w.box) { const b = cnt(box, isB); if (b > w.had) loads.push(b - w.had); convertBox();
      if (left > 0 && (near || haunted)) { left--; showBox(); } } } });
  // The server opens the condenser window by itself: a new window object, the old one is dead.
  function showBox(had = cnt(box, isB), late = lateItems) {
    if (emcTitles) title = `${(emcTitles++ * 73728).toLocaleString("en-US")} EMC`;
    const n = fakeTable(reg, { inv: bot.inventory.slots, own: box, start: 54, type: "minecraft:generic_9x6", ignore });
    n.w.title = title; n.w.box = true; n.w.had = had;
    const real = n.bot.clickWindow;
    bot.clickWindow = async (...a) => { if (bot.currentWindow === n.w) await real(...a); };
    bot._syncWindow = async w => { if (bot.currentWindow !== w) await new Promise(() => {}); };
    bot.currentWindow = n.w;
    if (!late && lateFill) { lateFill.items.forEach((it, i) => { box[i] = it; }); lateFill = null; n.w.had = cnt(box, isB); }
    if (late) { const items = lateFill ? lateFill.items : box.splice(0, 54, ...Array(54).fill(null)); lateFill = { at: pauses + 2, items, w: n.w }; } else bot.emit("windowOpen", n.w);
    return n.w;
  }
  let lateFill = null;
  for (const [slot, [n, c]] of Object.entries(inv)) bot.inventory.slots[slot] = makeItem(reg, n, c);
  const redIn = arr => cnt(arr, x => x.components?.[1]?.data === "oraxen:red_matter");
  const loose = () => stores.reduce((n, s) => n + cnt(s.slots, isB), 0);
  const storage = { version: 3, deliver() { throw new Error("no"); }, hasHold: () => false, stock: n => n === "diamond_block" ? loose() : 0, totals: n => n === RED ? redIn(dump) + red : 0,
    sources: n => n === "diamond_block" ? stores.filter(s => cnt(s.slots, isB)).map(chest => ({ chest, count: cnt(chest.slots, isB) })) : [],
    reportContents: () => ({}), dropoffChest: () => ({ id: 7, detected_name: "dumpchest", x: -2, y: 64, z: 0 }), bringToChests: () => [] };
  globalThis.TorikBotShared = { storage };
  const orders = new Map(); let id = 1, cs = { ...state };
  const store = {
    config: () => ({ source: "network", botId: 1, table: null, paused: false, clickDelayMs: 0, tableRadius: 16, dumpChestName: "dumpchest", condenser: cond, condenserKeepBlocks: keep }),
    condenserState: () => cs, setCondenserState: s => { cs = s; }, chestRoleAt: () => role,
    add: (item, count, rule = null) => { const o = { id: id++, item, count, made: 0, status: "queued", rule: rule && JSON.stringify(rule), updated_at: new Date().toISOString().replace("T", " ").slice(0, 19) }; orders.set(o.id, o); return o; },
    ruleOf: o => JSON.parse(o?.rule || "null"), active: () => [...orders.values()].filter(o => ["queued", "waiting", "running"].includes(o.status)),
    orders: () => [...orders.values()].reverse(), rules: () => rules,
    update: (i, f) => Object.assign(orders.get(i), f), order: i => orders.get(i), waiting: () => [], waitOf: () => null };
  const hooks = {};
  const worker = createWorker({ store, botOf: () => alive ? bot : null, botName: () => "crafter", now: () => clock, relog: (b, why) => { relogs.push(why); bot.currentWindow = null; near = false; },
    goals: { GoalNear: class { constructor(x, y, z, r) { this.r = r; } }, GoalInvert: class { constructor(g) { this.r = g.r; } } },
    pause: async (b, kind, ms) => { clock += ms; pauses++; await hooks.pause?.();
      if (lateFill && pauses >= lateFill.at) { const f = lateFill; lateFill = null; f.items.forEach((it, i) => { box[i] = it; }); bot.emit("windowOpen", f.w); }
      if (timerEvery && pauses % timerEvery === 0 && bot.currentWindow?.box && !lateFill) showBox(bot.currentWindow.had); },
    openWindow: (b, pos, what) => {
      near = true;
      if (what === "Matter Condenser" && !swapWindow) return showBox(undefined, false);   // the bot's own click resolves once the contents are there
      const own = what === "Matter Condenser" ? box : what === "dumpchest" ? dump : stores.find(s => s.detected_name === what).slots;
      const t = fakeTable(reg, { inv: bot.inventory.slots, own, start: 54, type: "minecraft:generic_9x6", ignore });
      if (what === "Matter Condenser" && emcTitles) title = `${(emcTitles++ * 73728).toLocaleString("en-US")} EMC`;
      t.w.title = what === "Matter Condenser" ? title : what;
      if (own === box) { t.w.box = true; t.w.had = cnt(box, isB); }
      bot.clickWindow = t.bot.clickWindow;
      // The server shows a new EMC count by opening the window again after every click.
      if (own === box && swapWindow) { const click = t.bot.clickWindow; let tw = t.w, cl = click; bot.clickWindow = async (...a) => { await cl(...a); const n = fakeTable(reg, { inv: bot.inventory.slots, own: box, start: 54, type: "minecraft:generic_9x6" }); n.w.title = `${++swapWindow * 1000} EMC`; n.w.box = true; n.w.had = tw.had; tw = n.w; cl = n.bot.clickWindow; bot.currentWindow = n.w; }; } bot._syncWindow = t.bot._syncWindow; bot.currentWindow = t.w; return t.w;
    } });
  return { relogs, away, showBox, bot, box, dump, store, worker, loads, maxSeen, loose, redIn, hooks, state: () => cs, blocksIn: a => cnt(a, isB), kill: () => { alive = false; }, setConvert: v => { convert = v; }, orders };
}
const go = async (s, count) => { const o = s.store.add(RED, count); await s.worker.tick(); return s.store.order(o.id); };

test("batch sizes: whole 19s, one shulker box at most, test batch first, kept blocks stay", () => {
  const b = o => C.batchSize({ red: 1e6, spare: 1e6, freeSlots: 34, proven: true, ...o });
  assert.strictEqual(b({}), 1710);
  assert.strictEqual(C.redFor(1710), 270);
  assert.strictEqual(b({ proven: false }), 19);
  assert.strictEqual(b({ red: 10 }), 76);
  assert.strictEqual(b({ spare: 40 }), 38);
  assert.strictEqual(b({ spare: 18 }), 0);
  assert.strictEqual(b({ freeSlots: 2 }), 114);
});

test("a big order goes in one shulker box at a time and everything ends in the dumpchest", async () => {
  const s = setup({ blocks: 5000, keep: 1000, convert: 700, inv: { 36: ["diamond_pickaxe", 1], 37: ["bread", 5] } });
  const o = await go(s, 600);
  assert.strictEqual(o.status, "done", o.message); assert.strictEqual(o.made, 600);
  assert.deepStrictEqual(s.loads, [1710, 1710, 380]);
  assert.ok(s.maxSeen.blocks <= 1728); assert.strictEqual(s.redIn(s.dump), 600);
  assert.strictEqual(s.loose(), 1200); assert.strictEqual(s.blocksIn(s.dump), 0);
  assert.strictEqual(s.box.filter(Boolean).length, 0);
  assert.strictEqual(s.bot.inventory.slots.filter(Boolean).length, 2);
});

test("a new condenser gets 19 blocks first, then full batches", async () => {
  const s = setup({ blocks: 3000, state: {} });
  const o = await go(s, 273);
  assert.strictEqual(o.status, "done", o.message);
  assert.deepStrictEqual(s.loads, [19, 1710]); assert.strictEqual(s.state().proven, true);
});

test("blocks already inside are used up before any more go in", async () => {
  const s = setup({ blocks: 3000, convert: 64, inside: [makeItem(reg, "diamond_block", 64), makeItem(reg, "diamond_block", 50)] });
  const o = await go(s, 21);
  assert.strictEqual(o.status, "done", o.message);
  assert.deepStrictEqual(s.loads, [19], "114 blocks inside gave 18, only 3 more were needed: 19 blocks");
});

test("a low yield stops the condenser, and it stays stopped", async () => {
  const s = setup({ blocks: 3000, state: {}, convert: "poor" });
  const o = await go(s, 100);
  assert.strictEqual(o.status, "failed"); assert.match(o.message, /19 diamond blocks gave 1 red matter instead of 3/);
  assert.deepStrictEqual(s.loads, [19]); assert.strictEqual(s.redIn(s.dump), 1);
  const o2 = await go(s, 100);
  assert.strictEqual(o2.status, "failed"); assert.deepStrictEqual(s.loads, [19]);
});

test("a condenser that doesn't move stops after 10 minutes", async () => {
  const s = setup({ blocks: 3000, convert: "none" });
  const o = await go(s, 100);
  assert.strictEqual(o.status, "failed"); assert.match(o.message, /hasn't changed for 10 minutes/);
  assert.strictEqual(s.loads.length, 1);
});

test("interrupted while converting (a new order right after): the next run collects it and doesn't load twice", async () => {
  const s = setup({ blocks: 1710, convert: "none" });
  const o = s.store.add(RED, 270);
  s.hooks.pause = () => { if (s.loads.length) { s.worker.cancel(o.id); s.hooks.pause = null; } };
  await s.worker.tick();
  assert.strictEqual(s.store.order(o.id).status, "cancelled"); assert.strictEqual(s.state().pending, 1710);
  s.setConvert("all");
  const o2 = await go(s, 270);
  assert.strictEqual(o2.status, "done", o2.message); assert.strictEqual(o2.made, 270); assert.strictEqual(s.loads.length, 1);
  assert.strictEqual(s.state().pending, 0);
});

test("wrong block, registered storage chest, and a box full of junk: nothing goes in", async () => {
  for (const [opt, re] of [[{ title: "Large Chest" }, /opened as "Large Chest", not a condenser/], [{ role: "storage" }, /Set it to Ignore/], [{ inside: Array.from({ length: 50 }, () => makeItem(reg, "dirt", 64)) }, /full of items it can't use \(dirt\)/]]) {
    const s = setup({ blocks: 3000, ...opt }); const o = await go(s, 30);
    assert.strictEqual(o.status, "failed"); assert.match(o.message, re); assert.deepStrictEqual(s.loads, []); assert.strictEqual(s.loose(), 3000);
  }
});

test("leftovers go to the dumpchest too; items the condenser can't use stay", async () => {
  const s = setup({ blocks: 100, inside: [matter("dark_matter", 2), makeItem(reg, "netherite_scrap", 1), makeItem(reg, "dirt", 3)] });
  const o = await go(s, 3);
  assert.strictEqual(o.status, "done", o.message);
  assert.strictEqual(s.dump.filter(x => x?.name === "netherite_scrap").length, 1);
  assert.strictEqual(s.dump.filter(x => x?.components?.[1]?.data === "oraxen:dark_matter").length, 1);
  assert.deepStrictEqual(s.box.filter(Boolean).map(x => x.name), ["dirt"]);
});

test("ignored clicks: exact amounts still", async () => {
  const s = setup({ blocks: 400, ignore: 0.2 });
  const o = await go(s, 30);
  assert.strictEqual(o.status, "done", o.message); assert.strictEqual(s.redIn(s.dump), 30); assert.strictEqual(s.loose(), 400 - 190);
});

test("rule: keep red matter in stock, sparing the kept blocks; short of blocks isn't a failure", async () => {
  const rule = { id: "k", type: "keep", output: RED, target: 60, enabled: true };
  const s = setup({ blocks: 500, keep: 300, red: 12, rules: [rule] });
  s.worker.checkRulesNow(); await s.worker.tick(); await s.worker.tick();
  const o = s.store.order(1);
  assert.strictEqual(o.status, "done", o.message); assert.strictEqual(o.made, 30); assert.strictEqual(s.loose(), 310);
  s.worker.checkRulesNow(); await s.worker.tick();
  assert.match(s.worker.ruleNotes().k, /Has 42 of 60; waiting for diamond blocks/); assert.strictEqual(s.orders.size, 1);
});

const { EventEmitter } = require("node:events");
test("titles: an EMC number or a condenser, nothing else", () => {
  for (const t of ["0 EMC", "1,400,832 EMC", "3.2M EMC", " 12 emc", "Matter Condenser"]) assert.ok(C.isTitle(t), t);
  for (const t of ["Large Chest", "EMC", "Shop: 5 EMC", "", null, "12 EMCs"]) assert.ok(!C.isTitle(t), String(t));
});

test("the EMC count reopening the window after every click doesn't lose or double anything", async () => {
  const s = setup({ blocks: 2000, swapWindow: 1 });
  const o = await go(s, 270);
  assert.strictEqual(o.status, "done", o.message); assert.deepStrictEqual(s.loads, [1710]);
  assert.strictEqual(s.redIn(s.dump), 270); assert.strictEqual(s.loose(), 290);
});

test("an EMC number that never stands still doesn't block it", async () => {
  const s = setup({ blocks: 100, emcTitles: 1, timerEvery: 1 }); const o = await go(s, 3);
  assert.strictEqual(o.status, "done", o.message); assert.deepStrictEqual(s.loads, [19]);
});

test("items that never stop changing end after an hour", async () => {
  const s = setup({ blocks: 100 }); let n = 0;
  s.hooks.pause = () => { s.box[50] = makeItem(reg, "diamond_block", 1 + n++ % 60); };
  const o = await go(s, 3);
  assert.strictEqual(o.status, "failed"); assert.match(o.message, /still changing after an hour/);
});

test("cancelled mid-batch: it goes back for the red matter by itself and puts nothing in", async () => {
  const s = setup({ blocks: 3000, convert: "none" });
  const o = s.store.add(RED, 270);
  s.hooks.pause = () => { if (s.loads.length) { s.worker.cancel(o.id); s.hooks.pause = null; } };
  await s.worker.tick(); s.setConvert("all");
  await s.worker.tick(); await s.worker.tick(); await s.worker.tick();
  assert.strictEqual(s.orders.size, 2); assert.strictEqual(s.store.order(2).status, "done", s.store.order(2).message);
  assert.strictEqual(s.redIn(s.dump), 270); assert.strictEqual(s.loads.length, 1); assert.strictEqual(s.state().pending, 0);
});

test("a restart mid-batch: the order is queued again and nothing starts; a pause waits between batches", async () => {
  const s = setup({ blocks: 5000, convert: "none" });
  const o = s.store.add(RED, 540);
  s.hooks.pause = () => { if (s.loads.length) s.worker.stop(); };
  await s.worker.tick();
  assert.strictEqual(s.store.order(o.id).status, "queued"); assert.strictEqual(s.state().pending, 1710); assert.strictEqual(s.state().phase, "loaded");
  await s.worker.tick(); assert.strictEqual(s.loads.length, 1);

  const p = setup({ blocks: 5000 }); const cfg = p.store.config; let paused = false;
  p.store.config = () => ({ ...cfg(), paused });
  p.hooks.pause = () => { if (p.loads.length) paused = true; };
  const q = p.store.add(RED, 540); await p.worker.tick();
  assert.strictEqual(q.status, "queued"); assert.strictEqual(q.made, 270); assert.strictEqual(p.redIn(p.dump), 270); assert.strictEqual(p.loads.length, 1);
  p.hooks.pause = null; paused = false; await p.worker.tick();
  assert.strictEqual(q.status, "done", q.message); assert.strictEqual(p.redIn(p.dump), 540);
});

test("a condenser that refuses the blocks stops, and the blocks go back", async () => {
  const s = setup({ blocks: 200 }), open = s.bot;
  let real; const o = s.store.add(RED, 3);
  Object.defineProperty(open, "clickWindow", { configurable: true, get: () => async (...a) => { if (open.currentWindow?.box) return; return real(...a); }, set: v => { real = v; } });
  await s.worker.tick();
  assert.strictEqual(o.status, "failed"); assert.match(o.message, /didn't take any diamond blocks/);
  assert.strictEqual(s.loose() + s.blocksIn(s.dump), 200);
});

function noteBot({ name = "note_block", opens = 1, at = new Vec3(3.5, 64, 0.5) } = {}) {
  const bot = Object.assign(new EventEmitter(), { registry: reg, entity: { position: at, eyeHeight: 1.62 }, clicked: 0, controls: {}, setControlState(k, v) { this.controls[k] = v; }, async lookAt() {},
    blockAt: p => p.x === 0 && p.y === 64 && p.z === 0 ? { name, position: new Vec3(0, 64, 0), shapes: [[0, 0, 0, 1, 1, 1]], boundingBox: "block" } : p.y < 64 ? { name: "stone", shapes: [[0, 0, 0, 1, 1, 1]], boundingBox: "block", position: p } : { name: "air", shapes: [], boundingBox: "empty", position: p },
    async activateBlock(b, dir, cur) { this.clicked++; this.last = { b, dir, cur }; if (this.clicked >= opens) setImmediate(() => this.emit("windowOpen", { title: "0 EMC" })); } });
  return bot;
}
test("opening the note block: right-click within reach, one retry, walks closer first, leaves no listeners", async () => {
  const b = noteBot(); const w = await C.openCondenser(b, { x: 0, y: 64, z: 0 });
  assert.strictEqual(w.title, "0 EMC"); assert.strictEqual(b.clicked, 1); assert.strictEqual(b.last.dir.x, 1); assert.strictEqual(b.controls.sneak, false);
  const r = noteBot({ opens: 2 }); await C.openCondenser(r, { x: 0, y: 64, z: 0 }, { timeoutMs: 20 }); assert.strictEqual(r.clicked, 2);
  const n = noteBot({ opens: 9 }); await assert.rejects(C.openCondenser(n, { x: 0, y: 64, z: 0 }, { timeoutMs: 20 }), /didn't open/);
  for (const x of [b, r, n]) assert.strictEqual(x.listenerCount("windowOpen"), 0);
  const far = noteBot({ at: new Vec3(20.5, 64, 0.5) });
  const goals = { GoalNear: class { constructor(...a) { this.a = a; } } };
  await C.openCondenser(far, { x: 0, y: 64, z: 0 }, { goals, walk: async () => { far.entity.position = new Vec3(4.1, 64, 0.5); } });
  assert.strictEqual(far.clicked, 1);
  await assert.rejects(C.openCondenser(noteBot({ name: "stone" }), { x: 0, y: 64, z: 0 }), /found stone/);
});

// ---- The server opening the condenser window again by itself (live, 2026-12-27) ----
const wholeRun = async (opts, check = () => {}) => {
  const s = setup({ blocks: 3000, state: {}, ...opts });
  const o = await go(s, 273);
  assert.strictEqual(o.status, "done", o.message);
  assert.deepStrictEqual(s.loads.reduce((a, b) => a + b, 0), 1729, "19 + 1710 blocks, none counted or moved twice");
  assert.strictEqual(s.redIn(s.dump), 273); assert.strictEqual(s.loose() + s.blocksIn(s.dump), 1271);
  assert.strictEqual(s.bot.currentWindow, null, "no window left open"); assert.strictEqual(s.box.filter(Boolean).length, 0);
  check(s);
};
for (const every of [3, 7, 20]) test(`the server refreshes the window on a timer (every ${every} pauses)`, () => wholeRun({ timerEvery: every, convert: 400 }));
test("...and ignores clicks too", () => wholeRun({ timerEvery: 9, ignore: 0.2 }));
test("...and sends the contents a moment after the window", () => wholeRun({ timerEvery: 11, lateItems: true }));
test("the window comes back after a close: closed again before the bot goes on", () => wholeRun({ reopens: 5 }, s => assert.deepStrictEqual(s.relogs, [])));
test("it comes back every time while the bot is near: it steps away", () => wholeRun({ reopens: 1e6 }, s => { assert.ok(s.away.length > 0); assert.deepStrictEqual(s.relogs, []); }));
test("both at once", () => wholeRun({ reopens: 1e6, timerEvery: 13, lateItems: true }));

test("it comes back even from a distance: the bot logs in again and the condenser stops", async () => {
  const s = setup({ blocks: 100, reopens: 1e6, haunted: true }); const o = await go(s, 3);
  assert.strictEqual(o.status, "failed"); assert.match(o.message, /even from a distance/);
  assert.strictEqual(s.relogs.length, 1); assert.deepStrictEqual(s.loads, []); assert.strictEqual(s.loose(), 100);
});

test("a window that turns up after the bot has left is closed", async () => {
  const s = setup({ blocks: 100 }); const o = await go(s, 3); assert.strictEqual(o.status, "done", o.message);
  s.showBox(); assert.ok(s.bot.currentWindow);
  await new Promise(r => setTimeout(r, 120));
  assert.strictEqual(s.bot.currentWindow, null);
});

test("a rule's batch: the bot leaves the condenser working for an urgent order, and collects afterwards", async () => {
  const s = setup({ blocks: 500, convert: 60, rules: [{ id: "k", type: "keep", output: RED, target: 60, enabled: true }] });
  const big = s.store.add(RED, 60, { id: "k", type: "keep" }); let kit;
  s.hooks.pause = () => { if (!kit && s.state().phase === "loaded") kit = s.store.add("chest", 1); };
  await s.worker.tick();
  assert.strictEqual(s.store.order(big.id).status, "queued", s.store.order(big.id).message);
  assert.match(s.store.order(big.id).message, /goes first/);
  assert.strictEqual(s.state().pending, 380);
  await s.worker.tick();
  assert.notStrictEqual(s.store.order(kit.id).status, "queued", "its turn came");
  await s.worker.tick();
  assert.strictEqual(s.store.order(big.id).status, "done", s.store.order(big.id).message);
  assert.strictEqual(s.redIn(s.dump), 60);
  assert.strictEqual(s.loose(), 120);
});
