// Auto eat settings (settings key autoeat_config, one set for every bot) and the per-bot
// switch (autoeat_bots: { id: { off: true } }). Every bot eats unless it is switched off.
const DEFAULTS = Object.freeze({
  eatAt: 14,              // eat when the food bar is at or below this (of 20)
  eatHealthAt: 12,        // also eat when health is at or below this and the bar isn't full
  goldenAt: 8,            // golden apples only when health is at or below this
  foods: [],              // foods it may eat and fetch; empty = every safe food (see food.js DEFAULT_SET)
  source: "foodchest",    // where it goes for food: home | foodchest ("storage" from 1.0/1.1 = foodchest + useStorage)
  useStorage: false,      // also take allowed food out of the storage network (storage chests the index says hold it)
  storageRange: 128,      // storage chests up to this far count as close by
  carry: 32,              // food it keeps in its inventory after a refill
  foodChests: [],         // extra chest positions to take food from ([{x,y,z}])
  tripWhenOut: true,      // out of food and hungry: go and get some, then back to the job
  restAtHome: true,       // a gathering bot doesn't eat by itself near home, unless it's at starveAt or eatHealthAt
  cookRaw: true,          // raw meat, fish and potatoes: cook them, and eat them raw only when hurt or when nothing cooked can be had
  cookStock: 256,         // less ready food than this in storage: the Smelting plugin cooks raw meat and fish from storage (0 = never)
  starveAt: 6,            // a busy job that can't pause: at or below this food, take food close by anyway
  homeCommand: "/home",
  rtpCommand: "/rtp",     // used when /home doesn't go through (warm-up cancelled), then /home again
  teleportWaitSeconds: 25,
  walkMax: 64,            // a food chest farther than this: /home first
  homeSearch: 16          // "At home": chests and barrels within this many blocks of where /home lands
});
const SOURCES = ["home", "foodchest"];
const bad = msg => Object.assign(new Error(msg), { status: 400 });
const clean = n => String(n || "").trim().toLowerCase().replace(/^minecraft:/, "").replace(/\s+/g, "_");

function pos(v) {
  const parts = typeof v === "string" ? v.trim().split(/[\s,]+/) : [v?.x, v?.y, v?.z];
  const [x, y, z] = parts.map(Number);
  if (![x, y, z].every(Number.isFinite)) throw bad(`Food chest "${typeof v === "string" ? v : JSON.stringify(v)}" must be three numbers: x y z`);
  return { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) };
}
function positions(v) {
  if (v == null || v === "") return [];
  const list = Array.isArray(v) ? v : String(v).split(/\r?\n|;/).map(s => s.trim()).filter(Boolean);
  if (list.length > 32) throw bad("At most 32 food chests");
  return list.map(pos);
}
function command(v, name, allowEmpty) {
  const s = String(v ?? "").trim();
  if (!s && allowEmpty) return "";
  if (!s.startsWith("/") || s.length > 100) throw bad(`${name} must start with /`);
  return s;
}

function validate(input = {}, base = DEFAULTS) {
  const c = { ...DEFAULTS, ...base }, has = k => input[k] !== undefined;
  const int = (k, lo, hi, name) => { if (!has(k)) return; const n = Number(input[k]); if (!Number.isFinite(n) || n < lo || n > hi) throw bad(`${name} must be a number from ${lo} to ${hi}`); c[k] = Math.round(n); };
  int("eatAt", 1, 19, "Eat at hunger");
  int("eatHealthAt", 0, 19, "Eat at health");
  int("goldenAt", 0, 19, "Golden apples at health");
  int("carry", 0, 640, "Food to carry");
  int("teleportWaitSeconds", 0, 120, "Teleport warm-up");
  int("walkMax", 8, 512, "Walk to food chests up to");
  int("homeSearch", 4, 48, "Search around home");
  int("starveAt", 0, 19, "Take food anyway at");
  int("storageRange", 16, 512, "Storage chests up to");
  if (has("foods")) {
    const list = Array.isArray(input.foods) ? input.foods : String(input.foods).split(/[\s,]+/);
    const names = [...new Set(list.map(clean).filter(Boolean))];
    if (names.length > 128 || names.some(n => !/^[a-z0-9_]{1,64}$/.test(n))) throw bad("Foods must be item ids like cooked_beef");
    c.foods = names;
  }
  // 1.0/1.1 had "storage" as its own source: now Food chests + the storage network option.
  if (has("source")) {
    if (input.source === "storage") { c.source = "foodchest"; c.useStorage = true; }
    else if (!SOURCES.includes(input.source)) throw bad("Food source must be home or foodchest");
    else c.source = input.source;
  }
  if (has("useStorage")) c.useStorage = !!input.useStorage;
  if (has("foodChests")) c.foodChests = positions(input.foodChests);
  if (has("tripWhenOut")) c.tripWhenOut = !!input.tripWhenOut;
  if (has("restAtHome")) c.restAtHome = !!input.restAtHome;
  if (has("cookRaw")) c.cookRaw = !!input.cookRaw;
  int("cookStock", 0, 100000, "Cooked food to keep in storage");
  if (has("homeCommand")) c.homeCommand = command(input.homeCommand, "Home command");
  if (has("rtpCommand")) c.rtpCommand = command(input.rtpCommand, "Random teleport command", true);
  return c;
}

function create(db) {
  const get = key => { try { const r = db.prepare("SELECT value FROM settings WHERE key=?").get(key); return r ? JSON.parse(r.value) : null; } catch { return null; } };
  const put = (key, v) => db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(key, JSON.stringify(v));
  let cache = null, botsCache = null;
  db.onOtherWrite?.("autoeat_config", () => { cache = null; }); db.onOtherWrite?.("autoeat_bots", () => { botsCache = null; });   // written by another thread
  const config = () => cache || (cache = (() => { try { return validate(get("autoeat_config") || {}); } catch { return { ...DEFAULTS }; } })());
  const bots = () => botsCache || (botsCache = get("autoeat_bots") || {});
  return {
    read: get, write: put,
    config,
    setConfig(input) { const next = validate(input, config()); put("autoeat_config", next); cache = next; return next; },
    enabled: id => !bots()[id]?.off,
    setEnabled(id, on) { const b = { ...bots() }; if (on) delete b[id]; else b[id] = { off: true }; put("autoeat_bots", b); botsCache = b; return !b[id]?.off; }
  };
}
module.exports = { create, validate, DEFAULTS, SOURCES };
