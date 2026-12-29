// Base building's small test server, with villagers that behave like the game's: they take a lectern
// that touches their cell, get two random offers, lose their job when the lectern goes (unless
// somebody traded with them), and walk out when they can. With chests, dropped lecterns and real trade windows.
const path = require("node:path");
const { Vec3 } = require("vec3");
const { createWorld } = require("../../../building/test/support/world");
const { passable, SIDES } = require("../../src/place");
const books = require("../../src/targets").books;

// The hall's shape: an aisle along x, a cell on each side every 2 blocks. Cell i: its villager, lectern and stand.
const Y = 65;
const cellAt = i => { const x = 2 + (i >> 1) * 2, side = i % 2 ? 1 : -1; return { villager: { x, y: Y, z: side * 3 }, lectern: { x, y: Y, z: side * 2 }, stand: { x, y: Y, z: side } }; };
function buildHall(n, { trapdoor = "closed", slab = true } = {}) {
  return ({ set }) => {
    const cols = Math.ceil(n / 2) * 2 + 3;
    for (let x = 0; x <= cols; x++) for (let z = -4; z <= 4; z++) for (let y = Y - 1; y <= Y + 3; y++) {
      const wall = y === Y - 1 || y === Y + 3 || x === 0 || x === cols || Math.abs(z) === 4 || (Math.abs(z) >= 2);
      set(x, y, z, wall ? "stone_bricks" : "air");
    }
    for (let i = 0; i < n; i++) {
      const { villager: v, lectern: l } = cellAt(i); set(v.x, Y, v.z, "air"); set(v.x, Y + 1, v.z, "air"); set(l.x, Y, l.z, "air"); set(l.x, Y + 1, l.z, "air");
      if (slab) set(l.x, Y - 1, l.z, "stone_brick_slab", { type: "bottom" });
      if (trapdoor) set(l.x, Y + 1, l.z, "oak_trapdoor", { half: "top", facing: "east", open: trapdoor === "open" ? "true" : "false" });
    }
  };
}
const CUSTOM = ["Blindness", "Critical", "Feast", "Famine", "Soulbound"];
const vanilla = books.ALL.map(id => ({ id, name: books.displayName(id), max: books.MAX[id] }));
// list: which enchantments the server has (index = number on the wire).
const registryOf = list => [...vanilla, ...CUSTOM.map(n => ({ id: n.toLowerCase(), name: n, max: 3 }))].filter(e => !list || list.includes(e.id));

async function createHallWorld({ cells = 4, hall = {}, chests = {}, enchants = null, sold = null, size = 5, delay = [150, 400], rolls = null, realistic = false } = {}) {
  const list = registryOf(enchants), w = await createWorld({ size, build: buildHall(cells, hall) }), { registry } = w, Item = require("prismarine-item")(registry), id = n => registry.itemsByName[n].id;
  const pool = (sold || list.map(e => e.id)).filter(x => !["soul_speed", "swift_sneak", "wind_burst"].includes(x)), villagers = [], drops = new Map(), log = { trades: [], swaps: 0, opened: 0, escaped: 0, dropped: 0, brokeTraded: 0 }; let eid = 1000, paused = false;
  const raw = i => i ? Item.toNotch(i) : Item.toNotch(null), rnd = n => Math.floor(Math.random() * n);
  const bookOf = (ench, level) => ({ present: true, itemCount: 1, itemId: id("enchanted_book"), addedComponentCount: 1, removedComponentCount: 0, components: [{ type: "stored_enchantments", data: { enchantments: [{ id: list.findIndex(e => e.id === ench), level }] } }], removeComponents: [] });
  const all = (n, d) => { for (const p of w.players.values()) p.c.write(n, d); };
  const uuid = n => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
  const chestOf = k => (chests[k] = chests[k] || {}, chests[k].slots = chests[k].slots || Object.assign(Array(27).fill(null), (chests[k].items || []).map(([n, c]) => new Item(id(n), c))), chests[k]);
  for (const k of Object.keys(chests)) { const [x, y, z] = k.split(",").map(Number); w.set(x, y, z, "chest"); chestOf(k); }

  // ---- Villagers
  const book = v => { const next = rolls?.shift(); if (next) return next; const pick = pool[rnd(pool.length)], e = list.find(e => e.id === pick), level = 1 + rnd(e.max); return { ench: e.id, level, price: Math.min(64, 2 + rnd(5 + level * 10) + 3 * level) }; };
  const offer = (pay, price, gives, also = null, rawOut = null) => ({ pay, price, gives, also, rawOut, uses: 0, max: gives === "emerald" ? 16 : 12 });
  function roll(v) {
    const kinds = rolls?.length ? ["book", ["paper", "shelf"][rnd(2)]] : ["book", "paper", "shelf"].sort(() => Math.random() - 0.5).slice(0, 2);
    v.offers = kinds.map(k => { if (k === "paper") return offer("paper", 24, "emerald"); if (k === "shelf") return offer("emerald", 9, "bookshelf"); const b = book(v); v.book = b; return offer("emerald", b.price, "enchanted_book", "book", bookOf(b.ench, b.level)); });
    if (!kinds.includes("book")) v.book = null; v.rolled++;
  }
  const PROF = { none: 0, farmer: 5, librarian: 9, nitwit: 11 };
  const meta = v => realistic ? null : { entityId: v.eid, metadata: [{ key: 16, type: "boolean", value: !!v.baby }, { key: 19, type: "villager_data", value: { villagerType: 2, villagerProfession: PROF[v.job], level: v.level } }] };
  const tell = v => { const m = meta(v); if (m) all("entity_metadata", m); };
  const show = (v, c) => { c.write("spawn_entity", { entityId: v.eid, objectUUID: uuid(v.eid), type: registry.entitiesByName[realistic ? "player" : "villager"].id, x: v.pos.x, y: v.pos.y, z: v.pos.z, velocity: { x: 0, y: 0, z: 0 }, pitch: 0, yaw: 0, headPitch: 0, objectData: 0 }); const m = meta(v); if (m) c.write("entity_metadata", m); };
  function addVillager(i, { job = "none", xp = 0, level = 1, baby = false, offers = null, at = null } = {}) {
    const cell = typeof i === "number" ? cellAt(i).villager : i, v = { eid: ++eid, cell, pos: at || new Vec3(cell.x + 0.5, cell.y, cell.z + 0.5), job, xp, level, baby, offers, lectern: null, rolled: 0, wait: 0 };
    if (job === "librarian" && !offers) roll(v); villagers.push(v); return v;
  }
  const isLectern = p => w.at(p.x, p.y, p.z)?.name === "lectern";
  const tick = setInterval(() => {
    if (paused) return; const t = Date.now();
    for (const v of villagers) {
      const feet = v.pos.floored();
      if (v.lectern && !isLectern(v.lectern)) { v.lectern = null; if (!v.xp && v.job === "librarian") { v.job = "none"; v.offers = null; v.wait = t + delay[0] + rnd(delay[1]); tell(v); } else if (v.xp) log.brokeTraded++; }
      if (!v.baby && v.job !== "nitwit" && !v.lectern && t > v.wait) {
        const near = SIDES.map(([x, z]) => feet.offset(x, 0, z)).filter(p => isLectern(p) && !villagers.some(o => o.lectern?.equals(p)));
        if (near[0]) { v.lectern = near[0]; if (v.job === "none") { v.job = "librarian"; roll(v); tell(v); } }
      }
      // It walks out as soon as there is a way.
      if (v.walks) for (const [x, z] of SIDES) { const p = feet.offset(x, 0, z); if (passable((a, b, c) => w.at(a, b, c), p.x, p.y, p.z)) { const q = p.offset(x * 2, 0, z * 2); v.pos = (w.at(q.x, q.y, q.z)?.boxes.length ? p : q).offset(0.5, 0, 0.5); v.walks = false; log.escaped++; all("sync_entity_position", { entityId: v.eid, x: v.pos.x, y: v.pos.y, z: v.pos.z, dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, onGround: true }); break; } }
    }
    for (const d of drops.values()) if (t - d.at > 500) for (const p of w.players.values()) if (Math.abs(p.pos.x - d.x) < 1.42 && Math.abs(p.pos.z - d.z) < 1.42 && Math.abs(p.pos.y - d.y) < 1.5 && drops.has(d.eid)) {
      drops.delete(d.eid); w.give(p.name, d.name, 1); p.c.write("collect", { collectedEntityId: d.eid, collectorEntityId: p.id, pickupItemCount: 1 }); all("entity_destroy", { entityIds: [d.eid] });
    }
  }, 50);
  function drop(name, x, y, z) {
    const d = { eid: ++eid, name, x: x + 0.3 + Math.random() * 0.4, y: y + 0.1, z: z + 0.3 + Math.random() * 0.4, at: Date.now() }; drops.set(d.eid, d); log.dropped++;
    all("spawn_entity", { entityId: d.eid, objectUUID: uuid(d.eid), type: registry.entitiesByName.item.id, x: d.x, y: d.y, z: d.z, velocity: { x: 0, y: 0, z: 0 }, pitch: 0, yaw: 0, headPitch: 0, objectData: 0 }); all("entity_metadata", { entityId: d.eid, metadata: [{ key: 8, type: "item_stack", value: raw(new Item(id(name), 1)) }] });
  }

  // ---- Windows: the bag, chests and trades, with left clicks, number keys and shift clicks
  function attach(p) {
    const c = p.c; let win = null, nextWin = 1; c.removeAllListeners("window_click");
    const max = i => registry.itemsByName[i.name].stackSize, same = (a, b) => a && b && a.type === b.type && JSON.stringify(a.components || []) === JSON.stringify(b.components || []) && max(a) > 1;
    const top = () => win ? win.slots.length : 0, get = s => !win ? p.slots[s] : s < top() ? win.slots[s] : p.slots[s - top() + 9], put = (s, i) => { if (i && !i.count) i = null; if (!win) p.slots[s] = i; else if (s < top()) win.slots[s] = i; else p.slots[s - top() + 9] = i; };
    const sync = () => { if (win) c.write("window_items", { windowId: win.id, stateId: 1, items: [...win.slots, ...p.slots.slice(9, 45)].map(raw), carriedItem: raw(p.cursor) }); c.write("window_items", { windowId: 0, stateId: 1, items: p.slots.map(raw), carriedItem: raw(p.cursor) }); };
    const intoBag = i => { for (let s = 9; s < 45 && i.count; s++) if (same(p.slots[s], i)) { const n = Math.min(i.count, max(i) - p.slots[s].count); p.slots[s].count += n; i.count -= n; } for (let s = 9; s < 45 && i.count; s++) if (!p.slots[s]) { p.slots[s] = Item.fromNotch(raw(i)); i.count = 0; } return i.count; };
    const deal = () => { const v = win.villager, ok = o => o && o.uses < o.max && win.slots[0]?.name === o.pay && win.slots[0].count >= o.price && (o.also ? win.slots[1]?.name === o.also : true); const o = [v.offers[win.pick], ...v.offers].find(ok); win.offer = o || null; win.slots[2] = o ? o.rawOut ? Item.fromNotch(o.rawOut) : new Item(id(o.gives), 1) : null; };
    const trades = () => c.write("trade_list", { windowId: win.id, trades: win.villager.offers.map(o => ({ inputItem1: { itemId: id(o.pay), itemCount: o.price, components: [] }, outputItem: o.rawOut || raw(new Item(id(o.gives), 1)), inputItem2: o.also ? { itemId: id(o.also), itemCount: 1, components: [] } : undefined, tradeDisabled: o.uses >= o.max, nbTradeUses: o.uses, maximumNbTradeUses: o.max, xp: 2, specialPrice: 0, priceMultiplier: 0.05, demand: 0 })), villagerLevel: win.villager.level, experience: win.villager.xp, isRegularVillager: true, canRestock: true });
    const pay = () => { const o = win.offer; win.slots[0].count -= o.price; if (!win.slots[0].count) win.slots[0] = null; if (o.also) { win.slots[1].count--; if (!win.slots[1].count) win.slots[1] = null; } o.uses++; win.villager.xp += 2; log.trades.push({ villager: win.villager, pay: o.pay, price: o.price, gives: o.gives }); deal(); };
    const close = () => { if (win?.villager) for (const s of [0, 1]) if (win.slots[s]) { const left = intoBag(win.slots[s]); if (left) log.lost = (log.lost || 0) + left; } win = null; };
    const openTrades = v => { win = { id: 10 + nextWin++ % 80, villager: v, slots: [null, null, null], pick: 0 }; log.opened++; c.write("open_window", { windowId: win.id, inventoryType: registry.windowsByName?.merchant?.id ?? 19, windowTitle: { type: "string", value: "Librarian" } }); trades(); sync(); };
    c.on("close_window", () => { close(); sync(); });
    c.on("use_entity", q => {
      const v = villagers.find(v => v.eid === q.target); if (!v || v.baby) return; const eye = p.pos.offset(0, 1.62, 0); if (eye.distanceTo(v.pos.offset(0, 1.2, 0)) > 4.5) return; close();
      if (realistic) { const none = !v.offers; win = { id: 10 + nextWin++ % 80, menu: v, slots: Array(27).fill(null) }; win.slots[11] = Item.fromNotch({ ...raw(new Item(id("emerald"), 1)), addedComponentCount: 1, components: [{ type: "custom_name", data: { type: "string", value: none ? "Empty trades" : "Trade" } }] }); c.write("open_window", { windowId: win.id, inventoryType: 2, windowTitle: { type: "string", value: "Bob (rep. 0)" } }); return sync(); }
      if (v.offers) openTrades(v);
    });
    c.on("select_trade", q => {
      if (!win?.villager) return; win.pick = q.slot; for (const s of [0, 1]) if (win.slots[s] && !intoBag(win.slots[s])) win.slots[s] = null;
      const o = win.villager.offers[q.slot], fill = (s, name) => { for (let k = 9; k < 45; k++) { const i = p.slots[k]; if (i?.name !== name) continue; const n = Math.min(i.count, 64 - (win.slots[s]?.count || 0)); if (!n) break; win.slots[s] = new Item(i.type, (win.slots[s]?.count || 0) + n); i.count -= n; if (!i.count) p.slots[k] = null; } };
      fill(0, o.pay); if (o.also) fill(1, o.also); deal(); sync();
    });
    c.on("window_click", q => {
      if (win && q.windowId !== win.id) return sync(); if (!win && q.windowId) return;
      if (win?.menu) { const v = win.menu; if (q.slot === 11) { win = null; if (v.offers) return openTrades(v); } return sync(); }
      const i = q.slot >= 0 ? get(q.slot) : null;
      if (win?.villager && q.slot === 2) { if (i && q.mode === 1) { while (win.slots[2]) { if (intoBag(win.slots[2])) break; pay(); if (win.villager.offers[win.pick] !== win.offer) break; } } else if (i && q.mode === 0 && !p.cursor) { p.cursor = i; pay(); } trades(); return sync(); }
      if (q.mode === 1 && i) { if (q.slot < top()) { if (!intoBag(i)) put(q.slot, null); } else if (win && !win.villager) { for (let s = 0; s < top() && i.count; s++) if (same(win.slots[s], i)) { const n = Math.min(i.count, max(i) - win.slots[s].count); win.slots[s].count += n; i.count -= n; } for (let s = 0; s < top() && i.count; s++) if (!win.slots[s]) { win.slots[s] = Item.fromNotch(raw(i)); i.count = 0; } if (!i.count) put(q.slot, null); } }
      if (q.mode === 0 && q.slot >= 0) {
        if (q.mouseButton === 1) { if (p.cursor && (!i || same(i, p.cursor))) { put(q.slot, new Item(p.cursor.type, (i?.count || 0) + 1)); if (!--p.cursor.count) p.cursor = null; } else if (i && !p.cursor) { const n = Math.ceil(i.count / 2); p.cursor = new Item(i.type, n); i.count -= n; if (!i.count) put(q.slot, null); } }
        else if (same(i, p.cursor)) { const n = Math.min(p.cursor.count, max(i) - i.count); i.count += n; p.cursor.count -= n; if (!p.cursor.count) p.cursor = null; } else { put(q.slot, p.cursor || null); p.cursor = i; }
      }
      if (q.mode === 2) { const h = 36 + q.mouseButton, t = p.slots[h]; p.slots[h] = i; put(q.slot, t); }
      if (win?.villager) deal(); sync();
    });
    c.on("block_place", q => { const k = `${q.location.x},${q.location.y},${q.location.z}`; if (!chests[k] || p.sneak) return; close(); win = { id: 10 + nextWin++ % 80, slots: chestOf(k).slots }; log.chests = (log.chests || 0) + 1; c.write("open_window", { windowId: win.id, inventoryType: 2, windowTitle: { type: "string", value: chests[k].title || "Chest" } }); sync(); });
    let digging = null; c.prependListener("block_dig", q => { digging = q.status === 2 || q.status === 0 ? w.at(q.location.x, q.location.y, q.location.z)?.name : null; });
    c.on("block_dig", q => { const { x, y, z } = q.location; if (digging === "lectern" && w.at(x, y, z).name !== "lectern") { log.swaps++; if (!w.loseDrops) drop("lectern", x, y, z); } });
  }
  async function join(name, pos = new Vec3(3.5, Y, 0.5), items = []) {
    const bot = await w.join(name, pos), p = w.players.get(name); attach(p); for (const [n, c] of items) w.give(name, n, c); for (const v of villagers) show(v, p.c); await new Promise(r => setTimeout(r, 300)); return bot;
  }
  // What the server tells every bot at login: its enchantments, and which of them librarians sell.
  function introduce(bot) {
    bot._client.emit("registry_data", { id: "minecraft:enchantment", entries: list.map(e => ({ key: `minecraft:${e.id}`, value: { type: "compound", value: { description: { type: "string", value: e.name }, max_level: { type: "int", value: e.max } } } })) });
    bot._client.emit("tags", { tags: [{ tagType: "minecraft:enchantment", tags: [{ tagName: "minecraft:tradeable", entries: pool.map(p => list.findIndex(e => e.id === p)) }] }] });
  }
  const base = addVillager;
  return { ...w, villagers, chests, log, list, pool, cellAt, join, introduce, drops, isLectern, tell, hold: v => { paused = v; }, count: (name, item) => w.players.get(name).slots.reduce((n, i) => n + (i?.name === item ? i.count : 0), 0),
    addVillager(...a) { const v = base(...a); for (const p of w.players.values()) show(v, p.c); return v; },
    remove(v) { villagers.splice(villagers.indexOf(v), 1); all("entity_destroy", { entityIds: [v.eid] }); },
    close() { clearInterval(tick); w.close(); } };
}
module.exports = { createHallWorld, buildHall, cellAt, registryOf, Y };
