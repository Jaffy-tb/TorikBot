// Librarian settings and which bots buy books, kept as JSON in core's settings table.
const { MAX, displayName, key } = require("./books");
const sharedChests = () => require("./core-lib")("trade").chests;
const DEFAULTS = {
  wanted: [],                 // [{ name, minLevel, maxPrice }] the books to buy, by in-game name ("Mending", "Blindness"), in priority order
  emeraldSource: "chest",     // chest (named emeraldChestName) | storage (the storage bot brings them)
  emeraldChestName: "Emeralds",
  emeraldChest: null,
  bookSource: "chest",        // chest (named bookChestName) | storage
  bookChestName: "Books",
  bookChest: null,
  output: "chest",            // chest (named after the enchantment, like "Mending") | storage (dumpchest)
  fillPercent: 66,            // chest output: an enchantment is done once its chest is this full (slots used)
  storageKeep: 32,            // storage output: an enchantment is done once storage holds this many of its books
  perRun: 0,                  // enchantments worked on together per run, in list order (0 = all; 1 = one at a time)
  restockOnTake: true,        // a bot took books out of an enchantment's chest (or storage): restock it soon
  restockDelaySeconds: 60,    // wait this long after a take (more takes in that time join the same run)
  autoCraft: true,            // ask the crafting plugin to craft books (and emeralds from emerald blocks) when they run low
  craftBooks: 64,             // books per crafting request
  craftWaitMinutes: 60,       // how long a run waits for crafted books when it has none
  carryEmeralds: 128,         // emeralds taken along per run
  carryBooks: 16,             // books taken along per run
  keepFreeSlots: 10,          // inventory slots kept empty for the bought books (less is taken along if needed)
  cycleMinutes: 60,
  hallSpot: null,
  searchRadius: 32,
  fenceMargin: 16,            // walks stay in a box this many blocks around the set spots (0 = no limit)
  maxVillagers: 40,
  returnLeftovers: true,      // emeralds and books left over go back where they came from
  // Anvil rush (the owner, 2026-12-17): while the Auto anvil runs and waits for books (its own
  // orders, or the kits bots' anvil jobs), the books it is short of go first and fastest.
  anvilRush: true,
  rushCycleSeconds: 60,
  lowPercent: 10,             // a chest under this full gets the same rush (the owner, 2026-12-17; 0 = off)       // a rush run this often while the anvil waits (5 min after one that bought nothing)
  fillCacheMinutes: 30,       // trust a chest's fill noted this recently instead of opening it again (0 = always open)
  emeraldFloor: 4000,         // under this many emeralds in storage, only rushed books are bought (0 = off)
  kitsEmeralds: 0,            // 1.4.41: emeralds kept for kits, on top of hardEmeraldFloor: only books kits wait for may use them (0 = off)
  hardEmeraldFloor: 0,        // 1.4.30: under this many (storage + carried), no run buys books, rushed or not; Run now still does (0 = off)
  offerCacheMinutes: 30,      // remember what each librarian sells for this long, so runs walk straight to the sellers
  // 1.4.21: with no books, buy bookshelves from librarians and break them (3 books each).
  shelfBooks: true,
  shelfMax: 1,                // bookshelves per run
  shelfMaxPrice: 20,          // emeralds per bookshelf at most
  shelfEmeraldFloor: 20000,   // only while storage keeps at least this many emeralds
  shelfSpot: null             // { x, y, z } where it places the bookshelf (null = a clear spot near the bot)
};
// A wanted book by its in-game name. Old entries ({ enchant: "mending" }) become { name: "Mending" }.
function cleanWanted(w) {
  const name = String(w?.name ?? (w?.enchant ? displayName(w.enchant) : "")).replace(/§[0-9a-fk-or]/gi, "").replace(/\s+(?:[IVX]{1,4})$/, "").trim();
  if (!name || name.length > 40 || !key(name)) throw new Error(`"${w?.name ?? w?.enchant ?? ""}" isn't an enchantment name (1 to 40 letters, like Blindness).`);
  const vanillaMax = MAX[key(name) === "curseofbinding" ? "binding_curse" : key(name) === "curseofvanishing" ? "vanishing_curse" : name.toLowerCase().replace(/[^a-z]+/g, "_")];
  const minLevel = Math.max(1, Math.min(vanillaMax || 10, Math.floor(Number(w.minLevel) || 1)));
  const maxPrice = Math.max(1, Math.min(64, Math.floor(Number(w.maxPrice) || 64)));
  return { name, minLevel, maxPrice };
}
function roman(s) {
  if (/^\d+$/.test(s)) return Number(s);
  const v = { I: 1, V: 5, X: 10, L: 50, C: 100 }; let n = 0;
  const t = String(s).toUpperCase();
  for (let i = 0; i < t.length; i++) { const a = v[t[i]] || 0, b = v[t[i + 1]] || 0; n += a < b ? -a : a; }
  return n || 1;
}
function pos(p, what) {
  if (p === null || p === "" || p === undefined) return null;
  if (typeof p === "object" && [p.x, p.y, p.z].every(v => v === "" || v == null)) return null;
  const q = { x: Number(p.x), y: Number(p.y), z: Number(p.z) };
  if (![q.x, q.y, q.z].every(Number.isFinite)) throw new Error(`${what} needs numbers for x, y and z.`);
  return { x: Math.floor(q.x), y: Math.floor(q.y), z: Math.floor(q.z) };
}
// A job another plugin already gave this bot (lower case, e.g. "mob farm"), or null.
// Every job plugin registers itself in TorikBotShared.jobs, so this also sees jobs
// that this plugin doesn't know by name.
function jobElsewhere(id, self) {
  for (const [name, j] of Object.entries(globalThis.TorikBotShared?.jobs || {})) {
    if (name === self) continue;
    try { if (j?.has?.(id)) return String(j.label || name).toLowerCase(); } catch {}
  }
  return null;
}

function create(db) {
  const get = key => { try { return JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(key)?.value || "null"); } catch { return null; } };
  const put = (key, v) => db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(key, JSON.stringify(v));
  const config = () => {
    const c = { ...DEFAULTS, ...(get("librarian_config") || {}) };
    c.wanted = (c.wanted || []).map(w => { try { return cleanWanted(w); } catch { return null; } }).filter(Boolean);
    return c;
  };
  function setConfig(input = {}) {
    const next = config();
    if (input.wanted !== undefined) {
      if (!Array.isArray(input.wanted)) throw new Error("wanted must be a list of { name, minLevel, maxPrice }.");
      const seen = new Set();
      next.wanted = input.wanted.map(cleanWanted).filter(w => { const k = key(w.name); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 100);
    }
    for (const k of ["emeraldSource", "bookSource", "output"]) if (input[k] !== undefined) {
      if (!["chest", "storage"].includes(input[k])) throw new Error(`${k} must be chest or storage.`);
      next[k] = input[k];
    }
    for (const [k, what] of [["emeraldChestName", "emerald chest"], ["bookChestName", "book chest"]]) if (input[k] !== undefined) {
      const v = String(input[k]).trim();
      if (!v || v.length > 50) throw new Error(`The ${what} name is 1 to 50 characters.`);
      next[k] = v;
    }
    if (input.emeraldChest !== undefined) next.emeraldChest = pos(input.emeraldChest, "The emerald chest");
    if (input.bookChest !== undefined) next.bookChest = pos(input.bookChest, "The book chest");
    if (input.hallSpot !== undefined) next.hallSpot = pos(input.hallSpot, "The villager hall spot");
    if (input.shelfSpot !== undefined) next.shelfSpot = pos(input.shelfSpot, "The bookshelf spot");
    if (input.returnLeftovers !== undefined) next.returnLeftovers = !!input.returnLeftovers;
    const num = (k, lo, hi) => { if (input[k] !== undefined) { const n = Math.floor(Number(input[k])); if (!Number.isFinite(n)) throw new Error(`${k} must be a number.`); next[k] = Math.max(lo, Math.min(hi, n)); } };
    for (const k of ["autoCraft", "restockOnTake", "anvilRush", "shelfBooks"]) if (input[k] !== undefined) next[k] = !!input[k];
    num("shelfMax", 0, 64); num("shelfMaxPrice", 1, 64); num("shelfEmeraldFloor", 0, 10000000);
    num("perRun", 0, 100); num("restockDelaySeconds", 0, 3600);
    num("rushCycleSeconds", 10, 3600); num("lowPercent", 0, 100); num("fillCacheMinutes", 0, 1440); num("offerCacheMinutes", 0, 1440); num("emeraldFloor", 0, 1000000); num("hardEmeraldFloor", 0, 1000000); num("kitsEmeralds", 0, 1000000);
    num("fillPercent", 1, 100); num("storageKeep", 1, 100000); num("craftBooks", 1, 640); num("craftWaitMinutes", 1, 600);
    num("carryEmeralds", 1, 1728); num("keepFreeSlots", 2, 30); num("carryBooks", 1, 640); num("cycleMinutes", 0, 24 * 60); num("searchRadius", 4, 96); num("fenceMargin", 0, 96); num("maxVillagers", 1, 200);
    put("librarian_config", next);
    return next;
  }
  // { [botId]: { nextAt } } for bots with the trading job on.
  const bots = () => get("librarian_bots") || {};
  function setBot(id, on) { const b = bots(); if (on) b[id] = { nextAt: b[id]?.nextAt || 0 }; else delete b[id]; put("librarian_bots", b); }
  function setNext(id, at) { const b = bots(); if (!b[id]) return; b[id].nextAt = at; put("librarian_bots", b); }
  // Chests found by name (opened and the title matched), remembered so the next run walks straight there.
  const found = () => get("librarian_found") || {};
  function remember(name, p) {
    const all = found(), k = String(name).toLowerCase(), list = all[k] || [];
    if (list.some(q => q.x === p.x && q.y === p.y && q.z === p.z)) return;
    all[k] = [{ x: p.x, y: p.y, z: p.z }, ...list].slice(0, 4); put("librarian_found", all);
  }
  function forget(name, p) {
    const all = found(), k = String(name).toLowerCase();
    all[k] = (all[k] || []).filter(q => !(q.x === p.x && q.y === p.y && q.z === p.z)); put("librarian_found", all);
  }
  // How full each enchantment's chest was when the bot last opened it: { key: { name, used, slots, at } }.
  const fills = () => get("librarian_fill") || {};
  function setFill(name, f) { const all = fills(); all[key(name)] = { name, used: f.used, slots: f.slots, at: Date.now() }; put("librarian_fill", all); }
  // Enchantments seen on librarians' books (for the name list on the page): { key: { name, max } }.
  const seen = () => get("librarian_seen") || {};
  function addSeen(list) {
    const all = seen(); let changed = false;
    for (const e of list) { const k = key(e.name); if (!k) continue; const max = Math.max(e.max || 1, e.level || 1, all[k]?.max || 1); if (!all[k] || all[k].max !== max) { all[k] = { name: e.name, max }; changed = true; } }
    if (changed) put("librarian_seen", all);
  }
  // Crafting requests this plugin made: { item: { orderId, at } }.
  const craftAsks = () => get("librarian_craft") || {};
  function setCraftAsk(itemName, v) { const all = craftAsks(); if (v) all[itemName] = v; else delete all[itemName]; put("librarian_craft", all); }
  // The server's enchantment registry as last received: [{ id, name, max }] in registry order.
  const registry = () => get("librarian_registry");
  const setRegistry = list => put("librarian_registry", list);
  const lastRuns = () => get("librarian_last") || {};
  function setLast(id, r) { const all = lastRuns(); all[id] = r; put("librarian_last", all); }

  // Read-only lookups into other plugins' data.
  const tableExists = name => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  // Chest spots by name and the dumpchest's name: shared with the anvil plugin (core rc.46 trade/chests).
  const dumpChestName = () => sharedChests().dumpChestName(db);
  // Where a chest of that name is: the storage plugin's scanned names (Drop-Off first),
  // the Drop inventory plugin's remembered spots, then this plugin's own.
  const chestsNamed = name => sharedChests().namedSpots(db, name, found());
  // Enchanted books the storage index holds (Storage and Drop-Off chests): [{ count, components, lore }].
  function storedBooks() {
    if (!tableExists("chest_contents") || !tableExists("chests")) return [];
    try {
      return db.prepare("SELECT cc.count, cc.item_json FROM chest_contents cc JOIN chests c ON c.id=cc.chest_id WHERE cc.item_name='enchanted_book' AND c.enabled=1 AND c.role IN ('storage','dropoff')").all()
        .map(r => { let d = {}; try { d = JSON.parse(r.item_json) || {}; } catch {} return { count: r.count, components: Array.isArray(d.components) ? d.components : [], enchants: d.enchants || [] }; });
    } catch { return []; }
  }
  // What each librarian sold when the bot last looked, by where it stands:
  // { "x,y,z": { at, offers: [{ index, price, in1, in2, uses, maxUses, disabled, enchants: [{ name, level }] }] } }.
  const offerCache = () => get("librarian_offers") || {};
  function setOffers(pos, offers, enchantsOf) {
    const all = offerCache(), k = `${Math.round(pos.x)},${Math.round(pos.y)},${Math.round(pos.z)}`;
    all[k] = { at: Date.now(), offers: (offers || []).filter(o => o.out?.name === "enchanted_book").map(o => ({
      index: o.index, price: o.price, in1: o.in1, in2: o.in2, uses: o.uses, maxUses: o.maxUses, disabled: !!o.disabled,
      enchants: (enchantsOf(o) || []).map(e => ({ name: e.name, level: e.level })) })),
      // 1.4.20: the villager's other trades too (bookshelves, paper ...), for planning book sources.
      other: (offers || []).filter(o => o.out?.name && o.out.name !== "enchanted_book").map(o => ({
        index: o.index, out: { name: o.out.name, count: o.out.count }, in1: o.in1, in2: o.in2, uses: o.uses, maxUses: o.maxUses, disabled: !!o.disabled })) };
    // Old spots (a villager that moved or died) drop out after a day.
    for (const [p, v] of Object.entries(all)) if (Date.now() - (v.at || 0) > 24 * 3600000) delete all[p];
    put("librarian_offers", all);
  }
  // Books the Auto anvil (and the kits bots' anvil jobs) are waiting for, while the anvil runs:
  // [{ name, level, n, who }] (n = books of that level still missing, 0 = not said).
  // The owner (2026-12-17): "when anvil and kit plugin are running do that": the Auto anvil's
  // orders count while it runs, the kits bots' anvil jobs while kits runs (either one alone).
  function anvilNeeds() {
    const out = [];
    const add = (o, who) => {
      if (!o || o.status !== "waiting" || !/not enough/i.test(o.message || "")) return;
      const m = /(\d+) more (.+?) ([IVXLC]+|\d+) needed/i.exec(o.message || "");
      out.push({ name: o.name, level: m ? roman(m[3]) : 1, n: m ? Number(m[1]) : 0, who });
    };
    if (get("anvil_running")) for (const o of get("anvil_orders") || []) if (!o.assignedTo) add(o, "Auto anvil");
    // Kits 1.1.42 says exactly what is missing ({ at, books: [{ name, level, n, ones, waited }] }); before that only its messages do.
    const kits = get("kits_running") ? get("kits_needs") : null;
    if (Array.isArray(kits?.books)) { for (const b of kits.books) if (b?.name && b.ones > 0) out.push({ name: b.name, level: b.level || 1, n: b.n || 1, who: "Kits", ones: b.ones, waited: b.waited !== false, at: kits.at || 0 }); }
    else if (get("kits_running")) for (const o of Object.values(get("kits_books") || {})) add(o, "Kits");
    return out;
  }
  const otherJob = id => (get("fishing_bots") || {})[id] ? "fishing" : (get("gathering_running") || {})[id] ? "gathering" : (get("trading_bots") || {})[id] ? "emerald trading" : jobElsewhere(id, "librarian");
  // /home as Drop inventory has it set (Settings there), for a bot that ended up far away.
  const homeCommand = () => { const c = get("inventory_drop_config"); return (c && c.homeCommand) || "/home"; };
  const shelfPlaced = () => get("librarian_shelf_placed");
  const setShelfPlaced = v => put("librarian_shelf_placed", v);
  return { shelfPlaced, setShelfPlaced, offerCache, setOffers, anvilNeeds, homeCommand, config, setConfig, bots, setBot, setNext, remember, forget, lastRuns, setLast, dumpChestName, chestsNamed, otherJob, fills, setFill, seen, addSeen, craftAsks, setCraftAsk, registry, setRegistry, storedBooks };
}
module.exports = { create, DEFAULTS, cleanWanted };
