// A made-up storage, crafting bot and tables for whole orders (worker.test.js, turns.test.js).
const { Vec3 } = require("vec3");
const reg = require("minecraft-data")("26.1");
const { createWorker } = require("../src/worker");
const { fakeTable, makeItem } = require("./helpers");

function setup({ stock = {}, inv = {}, ignore = 0, source = "supply", chests = [], rules = [], realStore = null, now = Date.now, onOpen = () => {} }) {
  const supply = Array(27).fill(null), dump = Array(27).fill(null);
  const bot = { registry: reg, quickBarSlot: 0, entity: { position: new Vec3(0, 64, 0) }, inventory: { slots: Array(46).fill(null) }, currentWindow: null,
    supportFeature: f => f === "stateIdUsed", setQuickBarSlot(q) { this.quickBarSlot = q; },
    blockAt: () => ({ name: "crafting_table" }),
    closeWindow(w) {
      if (w.type === "minecraft:crafting") for (let s = 1; s <= 9; s++) if (w.slots[s]) { const e = [...Array(36).keys()].map(i => 9 + i).find(i => !bot.inventory.slots[i]); bot.inventory.slots[e] = w.slots[s]; w.slots[s] = null; }
      bot.currentWindow = null;
    } };
  for (const [slot, [name, count]] of Object.entries(inv)) bot.inventory.slots[slot] = makeItem(reg, name, count);
  const delivered = [], reports = [];
  // Whole-network mode: storage chests with real contents, and an index the API reports from.
  const net = chests.map((c, i) => ({ id: 100 + i, detected_name: `store${i}`, x: 4 + i, y: 64, z: 4, slots: Array(27).fill(null), index: null, ...c }));
  for (const c of net) { (c.items || []).forEach(([n, k], s) => { c.slots[s] = makeItem(reg, n, k); }); c.index = c.indexed || c.slots.filter(Boolean).map(x => [x.name, x.count]); }
  const indexed = name => net.reduce((a, c) => a + c.index.filter(([n]) => n === name).reduce((x, [, k]) => x + k, 0), 0);
  const storage = { version: 1,
    stock: n => source === "network" ? indexed(n) : (stock[n] || 0), hasHold: () => false,
    sources: n => net.filter(c => c.index.some(([k]) => k === n)).map(c => ({ chest: c, count: indexed(n) })),
    reportContents(id, items) { const c = net.find(x => x.id === id); reports.push([id, items.map(i => [i.name, i.count])]); c.index = items.map(i => [i.name, i.count]); return { removed: {} }; },
    bringToChests: () => [{ id: 5, name: "craftchest", x: 2, y: 64, z: 0 }],
    dropoffChest: () => ({ id: 733, detected_name: "dumpchest", x: -2, y: 64, z: 0 }),
    deliver(name, n) {
      if ((stock[name] || 0) < n) throw new Error(`Not enough ${name}`);
      stock[name] -= n; delivered.push([name, n]);   // the storage index drops right away
      let left = n; for (let s = 0; s < 27 && left; s++) if (!supply[s]) { const c = Math.min(64, left); supply[s] = makeItem(reg, name, c); left -= c; }
      return { ok: true, tasks: [delivered.length], wait: async () => ({ delivered: n, failed: [] }) };
    } };
  const orders = new Map(); let nextId = 1; const ruleList = rules;
  const store = {
    config: () => ({ source, botId: 1, supplyChestId: 5, table: { x: 3, y: 64, z: 0 }, paused: false, clickDelayMs: 0, tableRadius: 16, dumpChestName: "dumpchest" }),
    add: (item, count, rule = null) => { const o = { id: nextId++, item, count, made: 0, status: "queued", message: null, rule: rule ? JSON.stringify(rule) : null, updated_at: new Date().toISOString().replace("T", " ").slice(0, 19) }; orders.set(o.id, o); return o; },
    ruleOf: o => { try { return JSON.parse(o?.rule || "null"); } catch { return null; } },
    active: () => [...orders.values()].filter(o => ["queued", "waiting", "running"].includes(o.status)),
    orders: () => [...orders.values()].reverse(),
    rules: () => ruleList,
    update: (id, f) => Object.assign(orders.get(id), f),
    order: id => orders.get(id),
    waiting: () => [...orders.values()].filter(o => o.status === "waiting"),
    waitOf: o => o?.wait || null
  };
  const notes = [];
  const seen = { online: true };
  const start = () => createWorker({ store: realStore ? realStore() : store, now, botOf: () => seen.online ? bot : null, botName: () => "crafter", notify: (id, t) => notes.push(t),
    openWindow: (b, pos, what) => {
      onOpen(what);
      const own = what === "dumpchest" ? dump : net.find(c => c.detected_name === what)?.slots || supply;
      const t = what === "crafting table" ? fakeTable(reg, { inv: bot.inventory.slots, start: 10, ignore })
        : fakeTable(reg, { inv: bot.inventory.slots, own, start: 27, type: "minecraft:generic_9x3", ignore });
      bot.clickWindow = t.bot.clickWindow; bot._syncWindow = t.bot._syncWindow; bot.currentWindow = t.w; return t.w;
    } });
  const worker = start();
  globalThis.TorikBotShared = { storage };
  const count = (arr, name) => arr.reduce((n, x) => n + (x?.name === name ? x.count : 0), 0);
  return { bot, store, worker, supply, dump, delivered, notes, count, stock, net, reports, indexed, seen, start };
}

module.exports = { setup, reg };
