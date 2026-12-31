// Kits settings, presets and orders, kept as JSON in core's settings table.
//
// Gear preset: one piece of gear with the enchantments it should get
//   { id, name, item, enchants: [{ name, level }] }   item = "diamond_sword" or a ProjectE key
// Kit: gear presets and extras that go into one shulker box together
//   { id, name, shulker, gear: [{ gearId, count }], extras: [{ item, count }] }
// Order: build a kit, or one gear preset on its own (the owner: "request individual tools and
// weapons"), `count` times
//   { id, type: "kit" | "gear", ref, count, made, status, message, retryAt, at }
const DEFAULTS = Object.freeze({
  botId: null,              // the kits bot (its own, not the Auto anvil's: the owner 2026-12-16)
  anvil: null,              // { x, y, z } its anvil (first set from the Auto anvil's spot)
  output: "storage",        // storage (the dumpchest; the storage bot sorts it) | chest (outputChest)
  outputChest: null,        // { x, y, z }
  packSpot: null,           // { x, y, z } where it places the shulker box to fill it
  craftGear: true,          // gear storage hasn't got: ask the crafting plugin
  craftShulkers: true,      // no empty shulker box in storage: ask the crafting plugin
  namedShulkers: true,      // no plain empty shulker box: use an empty one that has a name (1.1.37)
  askAnvil: true,           // books storage hasn't got (level 2+): ask the Auto anvil to make them
  mergeBooks: false,        // false: every book straight onto the piece (the owner); true: merge books first (fewer XP)
  bookFirst: "chest",       // where books are taken from first: chest (the enchantment's own chest) | storage
  checkMinutes: 10,         // an order waiting for gear or books is looked at again this often
  limit: 0,                 // never plan an anvil step above this many levels (0 = no limit). A test server never says
                            // "Too Expensive!": it caps the price instead, so no limit by default.
  costCap: 39,              // the most levels a test server asks for one step (estimates and XP farming use it;
                            // a higher real price raises it; 0 = no cap)
  keepFree: 2,              // inventory slots kept free
  leaveOut: true,           // a book or extra no bot can get for leaveOutMinutes: make the kit without it, unless it is a must (1.1.40)
  leaveOutMinutes: 60,
  helpers: []               // extra bots (ids) that enchant pieces for the orders and put them in storage
});
const SHULKER_COLORS = ["white", "orange", "magenta", "light_blue", "yellow", "lime", "pink", "gray", "light_gray", "cyan", "purple", "blue", "brown", "green", "red", "black"];
const SHULKERS = ["shulker_box", ...SHULKER_COLORS.map(c => `${c}_shulker_box`)];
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
  if (has("output")) { if (!["storage", "chest"].includes(input.output)) throw bad("output must be storage or chest"); c.output = input.output; }
  if (has("bookFirst")) { if (!["chest", "storage"].includes(input.bookFirst)) throw bad("Books first must be chest or storage"); c.bookFirst = input.bookFirst; }
  if (has("outputChest")) c.outputChest = pos(input.outputChest, "Output chest");
  if (has("packSpot")) c.packSpot = pos(input.packSpot, "Packing spot");
  if (has("anvil")) c.anvil = pos(input.anvil, "Anvil");
  if (has("botId")) { const n = input.botId === null || input.botId === "" ? null : Number(input.botId); if (n !== null && !(Number.isInteger(n) && n > 0)) throw bad("Pick a bot"); c.botId = n; }
  for (const k of ["craftGear", "craftShulkers", "namedShulkers", "askAnvil", "mergeBooks", "leaveOut"]) if (has(k)) c[k] = !!input[k];
  if (has("helpers")) { if (!Array.isArray(input.helpers)) throw bad("helpers must be a list of bots"); c.helpers = [...new Set(input.helpers.map(Number).filter(n => Number.isInteger(n) && n > 0))].slice(0, 8); }
  num("checkMinutes", 1, 240, "Look again every"); num("limit", 0, 10000, "Most levels for one anvil step"); num("costCap", 0, 10000, "The server's highest anvil price"); num("keepFree", 1, 20, "Free slots"); num("leaveOutMinutes", 5, 10080, "How long to wait before a kit goes without something");
  return c;
}
const cleanName = n => String(n ?? "").replace(/§[0-9a-fk-or]/gi, "").replace(/\s+(?:[IVX]{1,4}|\d{1,2})$/, "").trim();
const text = (v, max, what) => { const s = String(v ?? "").trim(); if (!s || s.length > max) throw bad(`${what} must be 1 to ${max} characters`); return s; };

// must: true | false as ticked on the page; not said = the usual ones (missing.js).
const must = x => typeof x.must === "boolean" ? { must: x.must } : {};

const VIEWS = new WeakMap();   // database -> the read-only order list (see ordersView)
function create(db, { itemName = n => n, stackSize = () => 64, isGear = () => true } = {}) {
  const get = key => { try { return JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(key)?.value || "null"); } catch { return null; } };
  const put = (key, v) => db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(key, JSON.stringify(v));
  // Kits before 1.0.17 saved the old default limit 39 (vanilla's "Too Expensive!"); a test server
  // caps prices instead, so that saved 39 becomes no limit once.
  { const c0 = get("kits_config"); if (c0 && !c0.capV) put("kits_config", { ...c0, ...(c0.limit === 39 ? { limit: 0 } : {}), capV: 1 }); }
  const config = () => ({ ...DEFAULTS, ...(get("kits_config") || {}) });
  function setConfig(input) { const c = validate(input, config()); put("kits_config", c); return c; }
  const running = () => !!get("kits_running");
  const setRunning = on => put("kits_running", !!on);
  const nextId = list => list.reduce((m, o) => Math.max(m, o.id), 0) + 1;

  // ---- Gear presets ----
  const gear = () => get("kits_gear") || [];
  function cleanGear(input) {
    const name = text(input.name, 40, "The preset name");
    const item = itemName(input.item);
    if (!isGear(item)) throw bad(`${input.item} isn't armour, a tool or a weapon`);
    const seen = new Set(), enchants = [];
    for (const e of input.enchants || []) {
      const n = cleanName(e.name), lv = Math.floor(Number(e.level));
      if (!n) continue;
      if (n.length > 40) throw bad(`"${e.name}" is too long for an enchantment name`);
      if (!Number.isFinite(lv) || lv < 1 || lv > 30) throw bad(`${n}: the level must be from 1 to 30`);
      const k = n.toLowerCase().replace(/[^a-z0-9]+/g, "");
      if (seen.has(k)) throw bad(`${n} is in the list twice`);
      seen.add(k); enchants.push({ name: n, level: lv, ...must(e) });
    }
    return { name, item, enchants };
  }
  function saveGear(input) {
    const list = gear(), g = cleanGear(input || {});
    if (input.id != null) {
      const o = list.find(x => x.id === Number(input.id)); if (!o) throw Object.assign(new Error("No such preset"), { status: 404 });
      Object.assign(o, g); put("kits_gear", list); return o;
    }
    const o = { id: nextId(list), ...g }; list.push(o); put("kits_gear", list); return o;
  }
  function removeGear(id) {
    id = Number(id);
    const users = kits().filter(k => k.gear.some(x => x.gearId === id));
    if (users.length) throw Object.assign(new Error(`Kit${users.length > 1 ? "s" : ""} ${users.map(k => `"${k.name}"`).join(", ")} use${users.length > 1 ? "" : "s"} this preset: take it out of ${users.length > 1 ? "them" : "it"} first`), { status: 409 });
    const list = gear(), next = list.filter(g => g.id !== id); if (next.length === list.length) return false; put("kits_gear", next); return true;
  }

  // ---- Kits ----
  const kits = () => get("kits_kits") || [];
  function slotsOf(k) {
    const gearSlots = k.gear.reduce((n, x) => n + x.count, 0);   // gear doesn't stack
    return gearSlots + k.extras.reduce((n, x) => n + Math.ceil(x.count / stackSize(x.item)), 0);
  }
  function cleanKit(input) {
    const name = text(input.name, 40, "The kit name");
    const shulker = input.shulker == null || input.shulker === "" ? "any" : String(input.shulker);
    if (shulker !== "any" && !SHULKERS.includes(shulker)) throw bad("Pick a shulker box colour (or any)");
    const presets = new Map(gear().map(g => [g.id, g]));
    const g = [], ex = [];
    for (const x of input.gear || []) {
      const id = Number(x.gearId), n = Math.floor(Number(x.count ?? 1));
      if (!presets.has(id)) throw bad("A gear preset in the kit doesn't exist any more");
      if (!Number.isFinite(n) || n < 1 || n > 27) throw bad("Gear count must be 1 to 27");
      const same = g.find(y => y.gearId === id); if (same) same.count += n; else g.push({ gearId: id, count: n });
    }
    for (const x of input.extras || []) {
      if (!String(x.item ?? "").trim()) continue;
      const item = itemName(x.item), n = Math.floor(Number(x.count ?? 1));
      if (/shulker_box$/.test(item)) throw bad("A shulker box can't go inside a shulker box");
      if (!Number.isFinite(n) || n < 1 || n > 27 * 64) throw bad(`${x.item}: how many must be 1 to 1728`);
      const same = ex.find(y => y.item === item); if (same) { same.count += n; if (x.must) same.must = true; } else ex.push({ item, count: n, ...must(x) });
    }
    if (!g.length && !ex.length) throw bad("Put something in the kit");
    const k = { name, shulker, gear: g, extras: ex };
    const slots = slotsOf(k);
    if (slots > 27) throw bad(`That's ${slots} slots; a shulker box holds 27`);
    return k;
  }
  function saveKit(input) {
    const list = kits(), k = cleanKit(input || {});
    if (input.id != null) {
      const o = list.find(x => x.id === Number(input.id)); if (!o) throw Object.assign(new Error("No such kit"), { status: 404 });
      Object.assign(o, k); put("kits_kits", list); return o;
    }
    const o = { id: nextId(list), ...k }; list.push(o); put("kits_kits", list); return o;
  }
  function removeKit(id) { const list = kits(), next = list.filter(k => k.id !== Number(id)); if (next.length === list.length) return false; put("kits_kits", next); return true; }

  // ---- Orders ----
  const orders = () => get("kits_orders") || [];
  // 1.1.34: the same list, read-only, parsed again only when the saved text changes. The kits bot
  // looked its orders up again for every item it checked (whose half-made piece is whose): 1.9%
  // of all busy time in the 12-27 11:27 profile. Frozen, so no caller can change the shared copy;
  // change orders through updateOrder and the others, as before.
  // Within one turn (one stretch of JavaScript, until the next await or callback) the saved text
  // is read once: the kits bot asks for it again for every item it checks, and the text is 280 KB
  // with every finished order in it. A save through this store reads it again at once.
  // Shared by every store made on this database: a save through any of them counts.
  if (!VIEWS.has(db)) VIEWS.set(db, { raw: undefined, list: Object.freeze([]), readThisTurn: false });
  const view = VIEWS.get(db);
  const freezeAll = v => { if (v && typeof v === "object" && !Object.isFrozen(v)) { for (const k of Object.keys(v)) freezeAll(v[k]); Object.freeze(v); } return v; };
  function ordersView() {
    if (view.readThisTurn) return view.list;
    view.readThisTurn = true; queueMicrotask(() => { view.readThisTurn = false; });
    let raw = null;
    try { raw = db.prepare("SELECT value FROM settings WHERE key=?").get("kits_orders")?.value ?? null; } catch {}
    if (raw !== view.raw) {
      let list = []; try { list = JSON.parse(raw || "null") || []; } catch {}
      view.raw = raw; view.list = freezeAll(Array.isArray(list) ? list : []);
    }
    return view.list;
  }
  const saveOrders = list => { view.readThisTurn = false; put("kits_orders", list); };
  // A name of its own for every preset and kit: ids are only counted up, so two copies of TorikBot have the same ones (1.1.41).
  function stamp(key) {
    const list = get(key) || []; if (list.every(x => x.uid)) return;
    for (const x of list) x.uid = x.uid || require("node:crypto").randomUUID();
    put(key, list);
  }
  function addOrder({ type, ref, count = 1 }) {
    if (!["kit", "gear"].includes(type)) throw bad("Order a kit or a gear preset");
    stamp("kits_gear"); stamp("kits_kits");
    const src = type === "kit" ? kits() : gear();
    const r = src.find(x => x.id === Number(ref)); if (!r) throw bad(`No such ${type === "kit" ? "kit" : "gear preset"}`);
    const n = Math.floor(Number(count));
    if (!Number.isFinite(n) || n < 1 || n > 64) throw bad("How many must be 1 to 64");
    const list = orders();
    // A copy of the preset as it was ordered: editing the preset later doesn't change it.
    const o = { id: nextId(list), type, ref: r.id, name: r.name, snapshot: JSON.parse(JSON.stringify(r)), count: n, made: 0, status: "queued", message: "", at: Date.now() };
    if (type === "kit") o.snapshot.gearPresets = r.gear.map(x => gear().find(g => g.id === x.gearId)).filter(Boolean);
    list.push(o); saveOrders(list); return o;
  }
  // Orders stopped by a restart, the bot leaving or the XP farm stopping go back to the queue
  // and pick up where they were (the owner: "instead of cancelling the order can u just pick it back
  // up when torikbot is back online"). Run at startup for orders older versions marked failed.
  const INTERRUPTED = /TorikBot is stopping|^stopped$|XP farm stopped|the bot left|isn't in game|not in game|disconnect|kicked|socket|ECONNRESET|the window closed|bot is offline/i;
  function recoverInterrupted() {
    const list = orders(); let n = 0;
    for (const o of list) if (o.status === "failed" && INTERRUPTED.test(o.message || "")) { o.status = "queued"; o.message = `interrupted (${o.message}); picks up where it left off`; n++; }
      else if (o.status === "failed" && /levels at the dearest step, over the/.test(o.message || "")) { o.status = "queued"; o.message = "picks up again: the server caps anvil prices, so there is no level limit"; n++; }
    if (n) saveOrders(list);
    return n;
  }
  function updateOrder(id, patch) { const list = orders(), o = list.find(x => x.id === id); if (!o) return null; Object.assign(o, patch); saveOrders(list); return o; }
  function removeOrder(id) { const list = orders(), next = list.filter(o => o.id !== id); if (next.length === list.length) return false; saveOrders(next); return true; }
  const due = (o, t) => ["queued", "running"].includes(o.status) || (o.status === "waiting" && !(o.retryAt > t));
  const dueOrders = (t = Date.now()) => orders().filter(o => due(o, t));
  const nextOrder = (t = Date.now()) => orders().find(o => due(o, t)) || null;

  // Requests it made to other plugins: { "craft:<item>": { id, at }, "book:<name>|<level>": { id, at } }.
  const asks = () => get("kits_asks") || {};
  // Books a kits bot makes itself (anvil makeOn records): { "botId:enchant:level": { name, level, count, made, status, message } }.
  const bookJobs = () => get("kits_books") || {};
  const setBookJob = (k, rec) => { const all = bookJobs(); if (rec) all[k] = rec; else delete all[k]; put("kits_books", all); };
  // The books open orders still lack: { at, books: [{ name, level, n, ones, waited }] } (runner.js openNeeds; the librarian reads it).
  const setNeeds = v => put("kits_needs", v);
  function setAsk(k, v) { const all = asks(); if (v) all[k] = v; else delete all[k]; put("kits_asks", all); }
  // Chests found by name.
  const found = () => get("kits_found") || {};
  function remember(name, p) {
    const all = found(), k = String(name).toLowerCase(), list = all[k] || [];
    if (list.some(q => q.x === p.x && q.y === p.y && q.z === p.z)) return;
    all[k] = [{ x: p.x, y: p.y, z: p.z }, ...list].slice(0, 4); put("kits_found", all);
  }
  function forget(name, p) { const all = found(), k = String(name).toLowerCase(); all[k] = (all[k] || []).filter(q => !(q.x === p.x && q.y === p.y && q.z === p.z)); put("kits_found", all); }
  // Other plugins' data, read only.
  const registry = () => get("librarian_registry") || null;
  // What each enchantment chest held when any bot last closed it (core containers events).
  const bookChests = () => get("kits_book_chests") || {};
  function setBookChest(k, v) { const all = bookChests(); all[k] = v; put("kits_book_chests", all); }
  const chestSpotsOwn = () => ({ ...(get("librarian_found") || {}), ...(get("anvil_found") || {}), ...found() });
  const librarian = () => get("librarian_config") || null;
  // What the librarian job saw each librarian sell, and what its last run said about an enchantment (by key).
  const librarianOffers = () => Object.values(get("librarian_offers") || {});
  function librarianSaid(k) {
    const runs = Object.values(get("librarian_last") || {}).filter(r => Array.isArray(r?.targets)).sort((a, b) => (b.finished || 0) - (a.finished || 0));
    for (const r of runs) { const t = r.targets.find(t => String(t.name || "").toLowerCase().replace(/[^a-z0-9]+/g, "") === k); if (t) return t.why || ""; }
    return "";
  }
  // Books and extras no bot can get right now (missing.js).
  const missing = () => get("kits_missing") || {};
  const setMissing = m => put("kits_missing", m);
  const lastRun = () => get("kits_last");
  const setLast = v => put("kits_last", v);
  return { config, setConfig, running, setRunning, gear, saveGear, removeGear, kits, saveKit, removeKit, slotsOf,
    orders, ordersView, addOrder, updateOrder, removeOrder, nextOrder, dueOrders, bookJobs, setBookJob, setNeeds, recoverInterrupted, INTERRUPTED, asks, setAsk, found, remember, forget, registry, chestSpotsOwn, librarian, librarianOffers, librarianSaid, missing, setMissing, lastRun, setLast, bookChests, setBookChest, db };
}
module.exports = { create, validate, cleanName, DEFAULTS, SHULKERS, SHULKER_COLORS };
