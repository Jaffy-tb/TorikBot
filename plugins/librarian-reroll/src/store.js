// Settings (one set for all halls), the halls, which bot works in which hall, and what is known
// about every villager spot. All of it survives a restart.
const { ask } = require("./util");
const { CROPS } = require("./farmers");
const DEFAULTS = Object.freeze({
  level: "top",               // top = the highest level | near = one below will do | any
  price: "good",              // good = the cheaper half, any price after many tries | any | max
  maxPrice: 30,               // with price "max"
  books: {},                  // own rules per book: { key: { skip: true } or { level: 3 } }
  openCells: true,            // also rerolls where the villager could walk out while the lectern is gone
  chestName: "Librarian supplies",
  useStorage: true,           // also takes supplies from storage chests near the hall
  auto: true,                 // a hall made by Base building gets a free bot by itself once villagers are in it
  farmers: null,              // farmers in a hall; null = 3 in the hall of a base on its own (Base building), else none
  crops: ["potato", "carrot", "pumpkin"],   // what is sold to them
  keepCrops: 128,             // of each crop, stays in storage to plant and to eat
  copies: null,               // of each book the hall sells, bought and kept in its storage; null = 4 at a base on its own, else none
  shop: false,                // may buy its first lectern in the server's /shop when nothing is there to make one
  homeCommand: ""             // back to the hall when the bot is somewhere else; "" = the usual home command
});
const PREFIX = "librarian_reroll_", bad = m => Object.assign(new Error(m), { status: 400 });
const COORDS = /-?\d+[\s,]+-?\d+[\s,]+-?\d+/;
function validate(input = {}, base = DEFAULTS) {
  const c = { ...DEFAULTS, ...base }, has = k => input[k] !== undefined;
  if (has("level")) { if (!["top", "near", "any"].includes(input.level)) throw bad("Level: highest, one below or any"); c.level = input.level; }
  if (has("price")) { if (!["good", "any", "max"].includes(input.price)) throw bad("Price: good, any or a maximum"); c.price = input.price; }
  if (has("maxPrice")) { const n = Number(input.maxPrice); if (!Number.isInteger(n) || n < 1 || n > 64) throw bad("Highest price: 1 to 64 emeralds"); c.maxPrice = n; }
  if (has("farmers")) { const n = input.farmers === null || input.farmers === "" ? null : Number(input.farmers); if (n !== null && (!Number.isInteger(n) || n < 0 || n > 20)) throw bad("Farmers: 0 to 20, or empty"); c.farmers = n; }
  if (has("copies")) { const n = input.copies === null || input.copies === "" ? null : Number(input.copies); if (n !== null && (!Number.isInteger(n) || n < 0 || n > 1000)) throw bad("Books to keep of each: 0 to 1000, or empty"); c.copies = n; }
  if (has("crops")) c.crops = CROPS.filter(n => Array.isArray(input.crops) && input.crops.includes(n));
  if (has("keepCrops")) { const n = Number(input.keepCrops); if (!Number.isInteger(n) || n < 0 || n > 100000) throw bad("Crops that stay in storage: 0 or more"); c.keepCrops = n; }
  for (const k of ["openCells", "useStorage", "auto", "shop"]) if (has(k)) c[k] = !!input[k];
  if (has("chestName")) c.chestName = String(input.chestName ?? "").trim().slice(0, 50) || DEFAULTS.chestName;
  if (has("homeCommand")) {
    const s = String(input.homeCommand ?? "").trim(); if (s && (!/^\/[^\s]/.test(s) || s.length > 100)) throw bad("The command back to the hall starts with /");
    if (COORDS.test(s)) throw bad("The command can't hold coordinates: they would be readable in the chat"); c.homeCommand = s;
  }
  if (has("books")) {
    const out = {}; for (const [k, o] of Object.entries(input.books || {}).slice(0, 1000)) {
      if (!/^[a-z0-9]{1,60}$/.test(k) || !o) continue;
      if (o.skip) out[k] = { skip: true }; else if (o.level === undefined || o.level === null || o.level === "") out[k] = {}; else { const n = Number(o.level); if (!Number.isInteger(n) || n < 1 || n > 255) throw bad("A book's level is a whole number from 1"); out[k] = { level: n }; }
    }
    c.books = out;
  }
  return c;
}
function create(db) {
  db.exec("CREATE TABLE IF NOT EXISTS librarian_reroll_spots (hall TEXT NOT NULL, spot TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (hall, spot))");
  const get = k => ask(() => JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(PREFIX + k)?.value || "null"));
  const put = (k, v) => db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(PREFIX + k, JSON.stringify(v));
  const change = (k, fn) => { const v = get(k) || {}; fn(v); put(k, v); return v; };
  const own = { settings: () => ({ ...DEFAULTS, ...(get("settings") || {}) }) };
  return {
    config: own.settings,
    update(input) { put("settings", validate(input, own.settings())); },
    // { bot id: hall id }
    bots: () => get("bots") || {},
    hallOf: id => (get("bots") || {})[id] || null,
    setBot: (id, hall) => change("bots", v => { if (hall) v[id] = hall; else delete v[id]; }),
    // Halls somebody built: { id: { name, x, y, z, dimension, radius, chests: [{ x, y, z }] } }
    halls: () => get("halls") || {},
    saveHall: (id, h) => change("halls", v => { if (h) v[id] = { ...v[id], ...h }; else delete v[id]; }),
    dropHall(id) { this.saveHall(id, null); db.prepare("DELETE FROM librarian_reroll_spots WHERE hall=?").run(id); change("counts", v => { delete v[id]; }); },
    // Halls where somebody stopped a bot by hand get no bot by themselves.
    left: () => get("left") || {}, setLeft: (id, on) => change("left", v => { if (on) v[id] = true; else delete v[id]; }),
    // The world the storage bot was last seen in: that is where the main storage is.
    storageIn: () => get("storage_in"), setStorageIn: v => put("storage_in", v),
    counts: id => (get("counts") || {})[id] || { tries: 0, dry: 0, seconds: 0 },
    setCounts: (id, c) => change("counts", v => { v[id] = c; }),
    spots: hall => db.prepare("SELECT data FROM librarian_reroll_spots WHERE hall=?").all(hall).map(r => ask(() => JSON.parse(r.data))).filter(Boolean),
    saveSpot: (hall, s) => db.prepare("INSERT OR REPLACE INTO librarian_reroll_spots(hall,spot,data) VALUES(?,?,?)").run(hall, s.id, JSON.stringify(s)),
    dropSpot: (hall, id) => db.prepare("DELETE FROM librarian_reroll_spots WHERE hall=? AND spot=?").run(hall, id),
    // The server's enchantments: { list, tradeable, double }, and books seen on offer that they don't mention.
    server: () => get("server"), setServer: v => put("server", v),
    seen: () => get("seen") || {}, addSeen: list => change("seen", v => { for (const e of list) v[e.key] = { name: e.name, max: Math.max(e.max || 1, e.level || 1, v[e.key]?.max || 1) }; }),
    // Chests found by name: { "name": [{ x, y, z }] }
    named: () => get("chests") || {}, remember: (name, p) => change("chests", v => { const k = name.toLowerCase(), l = (v[k] || []).filter(q => !(q.x === p.x && q.y === p.y && q.z === p.z)); v[k] = [p, ...l].slice(0, 8); }),
    forget: (name, p) => change("chests", v => { const k = name.toLowerCase(); v[k] = (v[k] || []).filter(q => !(q.x === p.x && q.y === p.y && q.z === p.z)); })
  };
}
module.exports = { create, validate, DEFAULTS };
