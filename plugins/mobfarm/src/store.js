// Per-bot mob farm settings (settings key mobfarm_jobs) and which bots are farming
// (mobfarm_running, so farming resumes after a reconnect or restart).
const DEFAULTS = Object.freeze({
  spot: null,               // { x, y, z } the block the bot stands on (its feet)
  tolerance: 1,             // blocks it may drift before it walks back
  returnCommand: "",        // e.g. "/home farm" or "/warp grinder": how it gets back from far away
  returnWaitSeconds: 10,    // teleport warm-up
  walkMax: 200,             // walks back itself when the spot is at most this far
  freeSlots: 0,             // "full" = this many empty slots or fewer
  whenFull: "sell",         // sell = sell, then throw the rest away here | sellHome = sell, then dump the rest at home | home = dump at home
  sellCommand: "/sell all", // "" = don't sell
  sellWaitSeconds: 3,
  discardMethod: "toss",    // toss = throw it (direction or at a block) | container = put it in a hopper/chest/dropper at discardSpot
  discardDirection: "north",// north | south | east | west | spot (toss at discardSpot)
  discardSpot: null,        // { x, y, z }
  keepFood: true,
  keepItems: [],            // item ids (wildcards ok) never sold-off-and-thrown or dumped
  killAura: true            // turn Combat's Kill Aura on at the spot (even near home), without Defend chases
});
const WHEN = ["sell", "sellHome", "home"], METHODS = ["toss", "container"], DIRS = ["north", "south", "east", "west", "spot"];
const bad = msg => Object.assign(new Error(msg), { status: 400 });
function pos(v, name) {
  if (v === null || v === "" || v === undefined) return null;
  const parts = typeof v === "string" ? v.trim().split(/[\s,]+/) : [v.x, v.y, v.z];
  if (parts.every(p => p === "" || p == null)) return null;
  const [x, y, z] = parts.map(Number);
  if (![x, y, z].every(Number.isFinite)) throw bad(`${name} must be three numbers: x y z`);
  return { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) };
}
function command(v, name, allowEmpty) {
  const s = String(v ?? "").trim();
  if (!s && allowEmpty) return "";
  if (!s.startsWith("/") || s.length > 100) throw bad(`${name} must start with /${allowEmpty ? " (or be empty)" : ""}`);
  return s;
}
function validate(input = {}, base = DEFAULTS) {
  const c = { ...DEFAULTS, ...base }, has = k => input[k] !== undefined;
  const int = (k, lo, hi, name) => { if (!has(k)) return; const n = Number(input[k]); if (!Number.isFinite(n) || n < lo || n > hi) throw bad(`${name} must be a number from ${lo} to ${hi}`); c[k] = Math.round(n); };
  if (has("spot")) c.spot = pos(input.spot, "AFK spot");
  if (has("discardSpot")) c.discardSpot = pos(input.discardSpot, "Discard spot");
  int("tolerance", 0, 8, "Drift allowed"); int("returnWaitSeconds", 0, 120, "Teleport wait"); int("walkMax", 0, 2000, "Walk back distance");
  int("freeSlots", 0, 20, "Empty slots"); int("sellWaitSeconds", 0, 60, "Wait after selling");
  if (has("returnCommand")) c.returnCommand = command(input.returnCommand, "The return command", true);
  if (has("sellCommand")) c.sellCommand = command(input.sellCommand, "The sell command", true);
  if (has("whenFull")) { if (!WHEN.includes(input.whenFull)) throw bad(`When full must be one of ${WHEN.join(", ")}`); c.whenFull = input.whenFull; }
  if (has("discardMethod")) { if (!METHODS.includes(input.discardMethod)) throw bad(`Discard method must be one of ${METHODS.join(", ")}`); c.discardMethod = input.discardMethod; }
  if (has("discardDirection")) { if (!DIRS.includes(input.discardDirection)) throw bad(`Toss direction must be one of ${DIRS.join(", ")}`); c.discardDirection = input.discardDirection; }
  for (const k of ["keepFood", "killAura"]) if (has(k)) c[k] = !!input[k];
  if (has("keepItems")) {
    const list = [...new Set((typeof input.keepItems === "string" ? input.keepItems.split(/[\n,]+/) : input.keepItems || []).map(s => String(s).trim().toLowerCase().replace(/^minecraft:/, "")).filter(Boolean))];
    const wrong = list.find(s => !/^[a-z0-9_*]{1,64}$/.test(s));
    if (wrong) throw bad(`"${wrong}" isn't an item id. Use ids like bone, or * as a wildcard like *_ingot.`);
    c.keepItems = list.slice(0, 100);
  }
  return c;
}
// What a ready-to-run job still needs, or null.
function missing(c) {
  if (!c.spot) return "Set the AFK spot first (stand the bot there and press \"AFK spot is where the bot is now\").";
  if (c.whenFull === "sell" && c.discardMethod === "container" && !c.discardSpot) return "Set the discard block (the hopper, chest or dropper the leftovers go into).";
  if (c.whenFull === "sell" && c.discardMethod === "toss" && c.discardDirection === "spot" && !c.discardSpot) return "Set the block to throw the leftovers at, or pick a direction.";
  return null;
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
  const all = () => get("mobfarm_jobs") || {};
  const config = id => ({ ...DEFAULTS, ...(all()[id] || {}) });
  function setConfig(id, input) { const a = all(); a[id] = validate(input, config(id)); put("mobfarm_jobs", a); return a[id]; }
  const running = () => get("mobfarm_running") || {};
  function setRunning(id, on) { const r = running(); if (on) r[id] = true; else delete r[id]; put("mobfarm_running", r); }
  // Other jobs on the same bot would fight over it.
  // With the controller plugin the bot's Strict/Auto mode decides (null = it may farm too).
  const otherJob = id => {
    const ctrl = globalThis.TorikBotShared?.controller;
    if (ctrl) return running()[id] ? null : ctrl.allows(id, "mobfarm");
    return (get("fishing_bots") || {})[id] ? "fishing" : (get("gathering_running") || {})[id] ? "gathering" : jobElsewhere(id, "mobfarm");
  };
  return { config, setConfig, running, setRunning, otherJob };
}
module.exports = { create, validate, missing, DEFAULTS };
