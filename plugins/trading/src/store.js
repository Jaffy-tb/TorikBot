// Trading settings and which bots trade, kept as JSON in core's settings table.
const { PROFESSIONS } = require("./professions");
const DEFAULTS = {
  name: "",                   // the first trade's name on the page (empty = "pumpkin (farmer)")
  profession: "farmer",       // which villagers to visit
  inputItem: "wheat",         // the trade: give this item, get emeralds
  supplyChests: [],           // [{ x, y, z }] chests holding the trade item
  cycleMinutes: 60,           // automatic run every N minutes (0 = only Run now)
  emeraldTarget: "chest",     // chest (the chest named emeraldChestName) | storage (the storage bot's dumpchest)
  emeraldChestName: "Emeralds",
  emeraldChest: null,         // { x, y, z }, optional: else the bot looks for the named chest close by
  hallSpot: null,             // { x, y, z }, optional: the middle of the villager hall
  searchRadius: 32,           // villagers within this many blocks of the hall spot (or the supply chests)
  fenceMargin: 16,            // walks stay in a box this many blocks around the set spots (0 = no limit)
  maxVillagers: 40,           // villagers visited in one run
  freeSlots: 3,               // inventory slots kept free for emeralds when taking the trade item
  autoFindSupply: true,       // also use chests near the supply chests that hold the trade item (added to the list when found)
  findRadius: 8,              // how far from the supply chests it looks for more
  fillPercent: 95,            // fill at least this much of the room with the trade item before trading (checks recently emptied chests too)
  maxRefills: 5,              // trips back to the supply chests in one run
  recheckMinutes: 10,         // a supply chest the bot emptied isn't checked again for this long (0 = always)
  returnLeftovers: true,      // put the trade item that's left back in the supply chests
  useStorage: true,           // supply chests empty: take the trade item from the storage network
  whenOut: null,              // none in storage either: off | request (crafting bot makes a shulker box worth) | craft (the bot crafts it; sticks). null = request for sticks, else off
  craftWaitMinutes: 30        // with nothing to trade, wait this long for a crafting order
};
const MAX_SUPPLY = 256;
const item = v => String(v ?? "").trim().toLowerCase().replace(/^minecraft:/, "");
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

// The settings each trade has for itself (the owner 2026-12-17: sticks too, with their own chests
// and their own villager hall). The first trade keeps them at the top of trading_config, as
// before; more trades are in trading_config.trades [{ id, name, ...these }].
const TRADE_KEYS = ["name", "profession", "inputItem", "supplyChests", "hallSpot", "searchRadius", "maxVillagers", "useStorage", "whenOut"];
const WHEN_OUT = ["off", "request", "craft"];
function applyTrade(next, input) {
  if (input.profession !== undefined) {
    const v = item(input.profession);
    if (!PROFESSIONS.includes(v)) throw new Error(`Unknown villager type "${v}". Pick one of: ${PROFESSIONS.join(", ")}.`);
    next.profession = v;
  }
  if (input.inputItem !== undefined) {
    const v = item(input.inputItem);
    if (!/^[a-z0-9_]{1,64}$/.test(v)) throw new Error("The trade item is an item id, like wheat or minecraft:paper.");
    if (v === "emerald") throw new Error("The trade item is what the bot gives the villager, not the emeralds.");
    next.inputItem = v;
  }
  if (input.supplyChests !== undefined) {
    if (!Array.isArray(input.supplyChests)) throw new Error("supplyChests must be a list of { x, y, z }.");
    const list = input.supplyChests.map((p, i) => pos(p, `Supply chest ${i + 1}`)).filter(Boolean);
    const seen = new Set();
    next.supplyChests = list.filter(p => { const k = `${p.x},${p.y},${p.z}`; if (seen.has(k)) return false; seen.add(k); return true; });
    if (next.supplyChests.length > MAX_SUPPLY) throw new Error(`At most ${MAX_SUPPLY} supply chests.`);
  }
  if (input.hallSpot !== undefined) next.hallSpot = pos(input.hallSpot, "The villager hall spot");
  if (input.name !== undefined) { const v = String(input.name || "").trim(); if (v.length > 40) throw new Error("A trade name is at most 40 characters."); next.name = v; }
  const num = (k, lo, hi) => { if (input[k] !== undefined) { const n = Math.floor(Number(input[k])); if (!Number.isFinite(n)) throw new Error(`${k} must be a number.`); next[k] = Math.max(lo, Math.min(hi, n)); } };
  num("searchRadius", 4, 96); num("maxVillagers", 1, 200);
  // The owner 2026-12-17: when the supply chests are empty, take it from the storage network; with
  // none there either, ask the crafting bot for a shulker box worth, or craft it itself.
  if (input.useStorage !== undefined) next.useStorage = !!input.useStorage;
  if (input.whenOut !== undefined) { if (!WHEN_OUT.includes(input.whenOut)) throw new Error(`whenOut is one of ${WHEN_OUT.join(", ")}.`); next.whenOut = input.whenOut; }
}
const tradeLabel = t => t.name || `${t.inputItem} (${t.profession})`;

function create(db) {
  const get = key => { try { return JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(key)?.value || "null"); } catch { return null; } };
  const put = (key, v) => db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(key, JSON.stringify(v));
  const config = () => ({ ...DEFAULTS, trades: [], ...(get("trading_config") || {}) });
  // Every trade: [{ id: "main", ... }, ...more]; each with its own fields filled in.
  function trades() {
    const c = config();
    return [{ id: "main", ...pick(c) }, ...(c.trades || []).map(t => ({ ...pick(c), name: "", ...t }))];
  }
  const pick = c => Object.fromEntries(TRADE_KEYS.map(k => [k, c[k] ?? DEFAULTS[k] ?? null]));
  const trade = id => trades().find(t => t.id === (id || "main")) || null;
  // The settings one trade runs with: the shared ones plus that trade's own.
  function tradeConfig(id) {
    const c = config(), t = trade(id); if (!t) return null; const { trades: _all, ...rest } = c;
    const out = { ...rest, ...t, tradeId: t.id, label: tradeLabel(t) };
    if (out.whenOut == null) out.whenOut = out.inputItem === "stick" ? "request" : "off";
    if (out.useStorage == null) out.useStorage = true;
    return out;
  }
  function addTrade(input = {}) {
    const c = config(), t = { id: `t${Date.now().toString(36)}`, name: "", profession: "fletcher", inputItem: "stick", supplyChests: [], hallSpot: null, searchRadius: c.searchRadius, maxVillagers: c.maxVillagers };
    applyTrade(t, input);
    if ((c.trades || []).length >= 8) throw new Error("At most 9 trades.");
    put("trading_config", { ...c, trades: [...(c.trades || []), t] });
    return t;
  }
  function removeTrade(id) {
    if (!id || id === "main") throw new Error("The first trade can't be removed; change it instead.");
    const c = config(); put("trading_config", { ...c, trades: (c.trades || []).filter(t => t.id !== id) });
    const b = bots(); for (const v of Object.values(b)) if (Array.isArray(v.trades)) { v.trades = v.trades.filter(x => x !== id); if (!v.trades.length) v.trades = null; } put("trading_bots", b);
  }
  function setConfig(input = {}, tradeId = input.trade) {
    if (tradeId && tradeId !== "main") {
      const c = config(), i = (c.trades || []).findIndex(t => t.id === tradeId);
      if (i < 0) throw new Error("No such trade");
      const t = { ...c.trades[i] }; applyTrade(t, input);
      c.trades = c.trades.map((x, k) => k === i ? t : x);
      put("trading_config", c);
      const shared = Object.fromEntries(Object.entries(input).filter(([k]) => !TRADE_KEYS.includes(k) && k !== "trade"));
      return Object.keys(shared).length ? setConfig(shared, "main") : config();
    }
    const next = config();
    applyTrade(next, input);
    if (input.emeraldTarget !== undefined) {
      if (!["chest", "storage"].includes(input.emeraldTarget)) throw new Error("Emeralds go to chest or storage.");
      next.emeraldTarget = input.emeraldTarget;
    }
    if (input.emeraldChestName !== undefined) {
      const v = String(input.emeraldChestName).trim();
      if (!v || v.length > 50) throw new Error("The emerald chest name is 1 to 50 characters, like Emeralds.");
      next.emeraldChestName = v;
    }
    if (input.emeraldChest !== undefined) next.emeraldChest = pos(input.emeraldChest, "The emerald chest");
    if (input.returnLeftovers !== undefined) next.returnLeftovers = !!input.returnLeftovers;
    const num = (k, lo, hi) => { if (input[k] !== undefined) { const n = Math.floor(Number(input[k])); if (!Number.isFinite(n)) throw new Error(`${k} must be a number.`); next[k] = Math.max(lo, Math.min(hi, n)); } };
    num("cycleMinutes", 0, 24 * 60); num("fenceMargin", 0, 96); num("freeSlots", 1, 20); num("maxRefills", 0, 30); num("recheckMinutes", 0, 24 * 60); num("fillPercent", 0, 100); num("findRadius", 1, 32);
    if (input.autoFindSupply !== undefined) next.autoFindSupply = !!input.autoFindSupply;
    num("craftWaitMinutes", 0, 240);
    put("trading_config", next);
    return next;
  }
  // { [botId]: { nextAt } } for bots with the trading job on.
  const bots = () => get("trading_bots") || {};
  function setBot(id, on) { const b = bots(); if (on) b[id] = { nextAt: b[id]?.nextAt || 0, trades: b[id]?.trades ?? null }; else delete b[id]; put("trading_bots", b); }
  // Which trades a bot does: null = every trade no other job bot has taken; or a list of ids.
  function setBotTrades(id, list) {
    const ids = new Set(trades().map(t => t.id));
    const v = Array.isArray(list) ? [...new Set(list.map(String))].filter(x => ids.has(x)) : null;
    if (Array.isArray(list) && !v.length) throw new Error("Pick at least one trade, or All trades.");
    const b = bots(); b[id] = { nextAt: b[id]?.nextAt ?? 0, ...(b[id] || {}), trades: v }; put("trading_bots", b);
  }
  // The trades a bot runs now. A helper set to one trade takes it over from an "All trades"
  // bot while the helper is online (online(id) says so); offline, the All bot does it again.
  function tradesFor(id, online = () => true) {
    const b = bots(), mine = b[id]; if (!mine) return [];
    const all = trades();
    if (Array.isArray(mine.trades)) return all.filter(t => mine.trades.includes(t.id));
    const taken = new Set();
    for (const [other, v] of Object.entries(b)) if (Number(other) !== Number(id) && Array.isArray(v.trades) && online(Number(other))) v.trades.forEach(x => taken.add(x));
    return all.filter(t => !taken.has(t.id));
  }
  function setNext(id, at) { const b = bots(); if (!b[id]) return; b[id].nextAt = at; put("trading_bots", b); }
  // Chests found by name (opened and the title matched), remembered so the next run walks straight there.
  const found = () => get("trading_found") || {};
  function remember(name, p) {
    const all = found(), k = String(name).toLowerCase(), list = all[k] || [];
    if (list.some(q => q.x === p.x && q.y === p.y && q.z === p.z)) return;
    all[k] = [{ x: p.x, y: p.y, z: p.z }, ...list].slice(0, 4); put("trading_found", all);
  }
  function forget(name, p) {
    const all = found(), k = String(name).toLowerCase();
    all[k] = (all[k] || []).filter(q => !(q.x === p.x && q.y === p.y && q.z === p.z)); put("trading_found", all);
  }
  // Supply chests the bot emptied: { "x,y,z": time } (0 clears it: leftovers went back in).
  const drained = () => get("trading_drained") || {};
  function markDrained(k, at = Date.now()) { const all = drained(); if (at) all[k] = at; else delete all[k]; put("trading_drained", all); }
  // Chests near the supply chests that it opened and found without the trade item: { "x,y,z": { at, empty } }.
  const notSupply = () => get("trading_not_supply") || {};
  function markNotSupply(k, empty) { const all = notSupply(); if (empty === null) delete all[k]; else all[k] = { at: Date.now(), empty: !!empty }; put("trading_not_supply", all); }
  // Add chests to the supply list (found automatically). Returns how many were added.
  function addSupply(list, tradeId = "main") {
    const t = trade(tradeId); if (!t) return 0;
    const have = new Set(t.supplyChests.map(p => `${p.x},${p.y},${p.z}`)), add = [];
    for (const p of list) { const k = `${p.x},${p.y},${p.z}`; if (!have.has(k) && t.supplyChests.length + add.length < MAX_SUPPLY) { have.add(k); add.push({ x: p.x, y: p.y, z: p.z }); } }
    if (add.length) setConfig({ supplyChests: [...t.supplyChests, ...add] }, tradeId);
    return add.length;
  }
  // Every chest the storage plugin knows (never a supply chest by accident).
  function storageChests() {
    if (!tableExists("chests")) return [];
    try { return db.prepare("SELECT x,y,z FROM chests").all(); } catch { return []; }
  }
  // Where a trade's round stopped when it ran out (the owner 2026-12-17: go back to that villager
  // and finish the round): { tradeId: { stoppedAt: {x,y,z}, pending: [{x,y,z}], at } }.
  const resume = id => (get("trading_resume") || {})[id] || null;
  // 1.4.3: villagers (by block position) that don't buy a trade's item, per trade, for a day.
  const notBuyers = id => { const all = (get("trading_notbuyer") || {})[id] || {}, now = Date.now(); return Object.fromEntries(Object.entries(all).filter(([, at]) => now - at < 24 * 3600000)); };
  function setNotBuyers(id, add) { const all = get("trading_notbuyer") || {}; all[id] = { ...notBuyers(id), ...add }; put("trading_notbuyer", all); }
  function setResume(id, v) { const all = get("trading_resume") || {}; if (v) all[id] = { ...v, at: Date.now() }; else delete all[id]; put("trading_resume", all); }
  const lastRuns = () => get("trading_last") || {};
  function setLast(id, r) { const all = lastRuns(); all[id] = r; put("trading_last", all); }

  // Read-only lookups into other plugins' data.
  const tableExists = name => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  const dumpChestName = () => { const c = get("inventory_drop_config"); return (c && c.dumpChestName) || "dumpchest"; };
  const squash = s => String(s || "").replace(/§[0-9a-fk-or]/gi, "").toLowerCase().replace(/[\s_-]+/g, "");
  // Where a chest of that name is: the storage plugin's scanned names (Drop-Off first),
  // the Drop inventory plugin's remembered spots, then this plugin's own.
  function chestsNamed(name) {
    const want = squash(name), out = [];
    if (tableExists("chests")) {
      try { for (const c of db.prepare("SELECT x,y,z,role,name,detected_name FROM chests WHERE enabled=1").all()) if (squash(c.detected_name) === want || squash(c.name) === want) out.push({ x: c.x, y: c.y, z: c.z, pri: c.role === "dropoff" ? 0 : 1 }); } catch {}
    }
    const drop = get("inventory_drop_named_chests") || {};
    for (const p of drop[want] || []) out.push({ ...p, pri: 2 });
    for (const p of found()[String(name).toLowerCase()] || []) out.push({ ...p, pri: 2 });
    return out;
  }
  const otherJob = id => (get("fishing_bots") || {})[id] ? "fishing" : (get("gathering_running") || {})[id] ? "gathering" : (get("librarian_bots") || {})[id] ? "librarian trading" : jobElsewhere(id, "trading");
  // /home as Drop inventory has it set (Settings there), for a bot that ended up far away.
  const homeCommand = () => { const c = get("inventory_drop_config"); return (c && c.homeCommand) || "/home"; };
  return { homeCommand, resume, setResume, notBuyers, setNotBuyers, config, setConfig, trades, trade, tradeConfig, addTrade, removeTrade, setBotTrades, tradesFor, bots, setBot, setNext, remember, forget, lastRuns, setLast, dumpChestName, chestsNamed, otherJob, drained, markDrained, notSupply, markNotSupply, addSupply, storageChests, MAX_SUPPLY };
}
module.exports = { create, DEFAULTS, TRADE_KEYS, WHEN_OUT, tradeLabel };
