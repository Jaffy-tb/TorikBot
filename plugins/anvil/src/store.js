// Auto anvil settings, orders and learned anvil prices, kept as JSON in core's settings table.
const DEFAULTS = Object.freeze({
  botId: null,               // the bot that runs the anvil (not the storage bot)
  anvil: null,               // { x, y, z } where the anvil stands (a new one is placed here when it breaks)
  anvilReturnCommand: "",    // e.g. "/home anvil": how it gets back to the anvil from far away (empty = walk)
  returnWaitSeconds: 10,
  spareAnvils: 1,            // anvils it carries to replace a broken one straight away
  craftAnvils: 2,            // anvils per crafting request when storage has none
  craftWaitMinutes: 60,      // how long it waits for crafted anvils
  waitFarmLevel: 30,         // farm XP up to this level while waiting for crafted anvils (0 = don't)
  useChest: true,            // take books from the chest named after the enchantment (the librarian's chests)
  useStorage: true,          // take books from the storage network
  output: "storage",         // storage (into the dumpchest, the storage bot sorts it) | chest (outputChest)
  outputChest: null,         // { x, y, z }
  whenShort: "wait",         // wait = combine what there is as high as it goes, combined books into storage, check again every shortCheckMinutes | stop
  shortCheckMinutes: 10,
  maxCost: 0,                // never pay more than this many levels for one combine (0 = no limit)
  keepFree: 3                // inventory slots kept free while carrying books
});
const MODES = { output: ["storage", "chest"], whenShort: ["wait", "stop"] };
const bad = msg => Object.assign(new Error(msg), { status: 400 });
function pos(v, name) {
  if (v === null || v === "" || v === undefined) return null;
  const parts = typeof v === "string" ? v.trim().split(/[\s,]+/) : [v.x, v.y, v.z];
  if (parts.every(p => p === "" || p == null)) return null;
  const [x, y, z] = parts.map(Number);
  if (![x, y, z].every(Number.isFinite)) throw bad(`${name} must be three numbers: x y z`);
  return { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) };
}
function validate(input = {}, base = DEFAULTS) {
  const c = { ...DEFAULTS, ...base }, has = k => input[k] !== undefined;
  const num = (k, lo, hi, name) => { if (!has(k)) return; const n = Number(input[k]); if (!Number.isFinite(n) || n < lo || n > hi) throw bad(`${name} must be a number from ${lo} to ${hi}`); c[k] = Math.round(n); };
  if (has("botId")) c.botId = input.botId === null || input.botId === "" ? null : Number(input.botId);
  if (has("anvil")) c.anvil = pos(input.anvil, "Anvil");
  if (has("outputChest")) c.outputChest = pos(input.outputChest, "Output chest");
  for (const k of ["useChest", "useStorage"]) if (has(k)) c[k] = !!input[k];
  for (const [k, list] of Object.entries(MODES)) if (has(k)) { if (!list.includes(input[k])) throw bad(`${k} must be one of ${list.join(", ")}`); c[k] = input[k]; }
  num("spareAnvils", 0, 4, "Spare anvils"); num("craftAnvils", 1, 16, "Anvils per crafting request"); num("craftWaitMinutes", 1, 600, "Wait for crafted anvils"); num("waitFarmLevel", 0, 100, "Farm XP while waiting up to level");
  num("shortCheckMinutes", 1, 240, "Check for books every"); num("maxCost", 0, 10000, "Most levels per combine"); num("keepFree", 1, 20, "Free slots");
  num("returnWaitSeconds", 0, 120, "Teleport wait");
  if (has("anvilReturnCommand")) {
    const s = String(input.anvilReturnCommand ?? "").trim();
    if (s && (!s.startsWith("/") || s.length > 100)) throw bad("The return command must start with / (or be empty)");
    c.anvilReturnCommand = s;
  }
  return c;
}
// What a ready-to-run job still needs, or null.
function missing(c) {
  if (c.botId == null) return "Pick the bot that runs the anvil.";
  if (!c.anvil) return "Set the anvil spot (point the bot at the anvil, or at the block it should stand on, and press \"Anvil is the block the bot looks at\").";
  if (c.output === "chest" && !c.outputChest) return "Set the output chest, or send finished books to storage.";
  if (!c.useChest && !c.useStorage) return "Let it take books from the enchantment's chest, storage, or both.";
  return null;
}
const cleanName = n => String(n ?? "").replace(/§[0-9a-fk-or]/gi, "").replace(/\s+(?:[IVX]{1,4}|\d{1,2})$/, "").trim();

function create(db) {
  const get = key => { try { return JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(key)?.value || "null"); } catch { return null; } };
  const put = (key, v) => db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(key, JSON.stringify(v));
  const config = () => ({ ...DEFAULTS, ...(get("anvil_config") || {}) });
  function setConfig(input) { const c = validate(input, config()); put("anvil_config", c); return c; }
  const running = () => !!get("anvil_running");
  const setRunning = on => put("anvil_running", !!on);

  // Orders: [{ id, name, level, count, made, status, message, at }] in the order they run.
  const orders = () => get("anvil_orders") || [];
  const saveOrders = list => put("anvil_orders", list);
  function addOrder({ name, level, count = 1, requester = null }) {
    const n = cleanName(name);
    if (!n || n.length > 40 || !/[a-z]/i.test(n)) throw bad(`"${name ?? ""}" isn't an enchantment name (like Fortune or Blindness).`);
    const lv = Math.floor(Number(level)), ct = Math.floor(Number(count));
    if (!Number.isFinite(lv) || lv < 2 || lv > 30) throw bad("The level must be from 2 to 30.");
    if (!Number.isFinite(ct) || ct < 1 || ct > 64) throw bad("How many must be from 1 to 64.");
    const list = orders(), id = list.reduce((m, o) => Math.max(m, o.id), 0) + 1;
    list.push({ id, name: n, level: lv, count: ct, made: 0, status: "queued", message: "", at: Date.now(), ...(requester ? { requester: String(requester).slice(0, 40) } : {}) });
    saveOrders(list);
    return list.at(-1);
  }
  function updateOrder(id, patch) { const list = orders(), o = list.find(x => x.id === id); if (!o) return null; Object.assign(o, patch); saveOrders(list); return o; }
  function removeOrder(id) { const list = orders(); const next = list.filter(o => o.id !== id); if (next.length === list.length) return false; saveOrders(next); return true; }
  // The first order on the list that can run now. An order waiting for books steps aside
  // until its retryAt (the owner, 2026-12-14: start the next order meanwhile, then go back to it).
  // Failed orders keep trying too (the owner, 2026-12-16: "when i request a book i want it to keep
  // trying"): a failed order has a retryAt and runs again when it comes due.
  const due = (o, t) => ["queued", "running"].includes(o.status) || (["waiting", "failed"].includes(o.status) && o.retryAt != null && !(o.retryAt > t));
  // Minutes until the next try after `n` failures in a row: 5, 10, 20, 40, then every 60.
  const retryMinutes = n => Math.min(60, 5 * 2 ** Math.max(0, n - 1));
  // Orders another plugin's bot runs itself (makeOn: assignedTo = that bot) aren't the anvil bot's.
  const nextOrder = (t = Date.now()) => orders().find(o => !o.assignedTo && due(o, t)) || null;
  const waitingOrders = () => orders().filter(o => !o.assignedTo && o.status === "waiting");
  // The owner (2026-12-15): a restart must never fail an order. Orders that failed only because
  // TorikBot or the bot stopped (older versions) go back to the queue and pick up where they were.
  const INTERRUPTED = /TorikBot is stopping|^stopped$|XP farm stopped|the bot left|isn't in game|disconnect|kicked|socket|ECONNRESET/i;
  function recoverInterrupted() {
    const list = orders(); let n = 0;
    for (const o of list) {
      if (o.status !== "failed") continue;
      if (INTERRUPTED.test(o.message || "")) { o.status = "queued"; o.message = `interrupted (${o.message}); picks up where it left off`; n++; }
      else if (o.retryAt == null) { o.retryAt = Date.now(); o.failures = o.failures || 1; n++; }   // failed before 1.2.3: try again now
    }
    if (n) saveOrders(list);
    return n;
  }

  // Anvil prices the bot saw ({ costKey: levels }) beat vanilla's guess next time.
  const learned = () => get("anvil_costs") || {};
  function learn(k, cost) { const all = learned(); if (all[k] === cost) return; all[k] = cost; put("anvil_costs", all); }
  // Crafting requests for anvils: { orderId, at }.
  const craftAsk = () => get("anvil_craft");
  const setCraftAsk = v => put("anvil_craft", v);
  // Chests found by name (opened and the title matched).
  const found = () => get("anvil_found") || {};
  function remember(name, p) {
    const all = found(), k = String(name).toLowerCase(), list = all[k] || [];
    if (list.some(q => q.x === p.x && q.y === p.y && q.z === p.z)) return;
    all[k] = [{ x: p.x, y: p.y, z: p.z }, ...list].slice(0, 4); put("anvil_found", all);
  }
  function forget(name, p) { const all = found(), k = String(name).toLowerCase(); all[k] = (all[k] || []).filter(q => !(q.x === p.x && q.y === p.y && q.z === p.z)); put("anvil_found", all); }
  // What the bot last saw in an enchantment's chest: { key: { name, books: [{ level, rc }], at } }.
  const chestSeen = () => get("anvil_chest_seen") || {};
  function setChestSeen(k, v) { const all = chestSeen(); all[k] = v; put("anvil_chest_seen", all); }
  const lastRun = () => get("anvil_last");
  const setLast = v => put("anvil_last", v);

  // Read-only lookups into other plugins' data.
  // The librarian's enchantment registry (SuperEnchants names included) and its chests.
  const registry = () => get("librarian_registry") || null;
  const librarian = () => get("librarian_config") || null;
  const librarianFound = () => get("librarian_found") || {};
  // Enchanted books in Storage chests (storage index): [{ chest, slot, count, components, enchants }].
  const storageBooks = () => require("./core-lib")("trade").chests.indexRows(db, "enchanted_book")
    .map(r => ({ chest: r.chest, slot: r.slot, count: r.count, components: r.item.components, enchants: r.item.enchants || [] }));
  return { config, setConfig, running, setRunning, orders, saveOrders, addOrder, updateOrder, removeOrder, nextOrder, waitingOrders, retryMinutes, recoverInterrupted, INTERRUPTED, learned, learn, craftAsk, setCraftAsk,
    found, remember, forget, chestSeen, setChestSeen, lastRun, setLast, registry, librarian, librarianFound, storageBooks, db };
}
module.exports = { create, validate, missing, cleanName, DEFAULTS };
