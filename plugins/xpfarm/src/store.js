// Per-bot XP farm settings (settings key xpfarm_jobs) and which bots are farming
// (xpfarm_running, so the farm resumes after a reconnect or restart).
// Two farm types (the owner, 2026-12-14), each with its own settings (own stand spot too):
//   infestation = armadillos splashed with Potion of Infestation, kill only the silverfish
//   grinder     = stand in one spot and kill the mobs that come into Kill Aura range
// Saved per bot as { type, infestation: {...}, grinder: {...} }; settings from before 1.1.0
// (one flat object) become the infestation settings.
const TYPES = ["infestation", "grinder"];
const DEFAULTS = Object.freeze({
  sharpBooks: false,        // put Sharpness books above VIII from storage on this bot's XP Boost sword (high ones are scarce, so per bot)
  spot: null,               // { x, y, z } the block the bot stands in, inside the kill area
  tolerance: 1,             // blocks it may drift before it walks back
  returnCommand: "",        // e.g. "/home xp": how it gets back from far away
  returnWaitSeconds: 10,    // teleport warm-up
  walkMax: 200,             // walks back itself when the spot is at most this far
  button: null,             // { x, y, z } the button (or lever) that fires the dispenser
  pressSpot: null,          // { x, y, z } where to stand to press it, when the button is out of reach of the stand spot
  pressMode: "clear",       // clear = press again once the silverfish are dead | timer = every pressEverySeconds
  pressEverySeconds: 30,    // never press more often than this (timer: press this often)
  clearSeconds: 4,          // clear: no silverfish for this long (XP orbs come in meanwhile)
  maxWaitSeconds: 120,      // clear: press anyway after this long (a silverfish stuck in a wall)
  watchRadius: 10,          // silverfish counted within this distance of the stand spot
  auraRange: 4.5,           // Kill Aura reach at the farm
  noSpawnPresses: 4,        // warn after this many presses in a row with no silverfish (dispenser empty?)
  stopAtLevel: 0,           // stop the farm at this XP level (0 = never)
  protectNames: [],         // mobs with these names are never hit
  // Mob grinder only:
  targets: [],              // mob ids to kill; empty = every mob of the ticked groups
  hostile: true, neutral: false, animals: false,   // groups when no list (Combat's rules: never villagers, players, golems, pets, named mobs)
  sweep: true,              // sword sweeps on (they hit the mobs next to the target too)
  yTolerance: 0,            // Kill Aura only hits mobs whose feet are this many blocks or less from the bot's Y level
  trash: true,              // put the mob drops in the server's trash window
  trashCommand: "/trash",
  mobDrops: true,           // also trash everything the zombies and skeletons drop, their worn-out gear too (src/drops.js)
  trashItems: ["rotten_flesh"],   // these item ids always go (plain ones; never gear or custom items)
  trashAt: 60,              // trash once one listed drop reaches this many (close to a stack of 64)
  trashWhenFree: 1,         // or sooner, when this many empty slots or fewer are left
  sellHand: true,           // /trash didn't work: hold each drop and run the sell-hand command
  sellHandCommand: "/sell hand",
  storeFallback: false      // neither worked: home trip, drops into the storage network's dumpchest (1.5.7: off unless asked for)
});
const GRINDER_DEFAULTS = Object.freeze({ watchRadius: 6 });
const MODES = ["clear", "timer"];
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
  const num = (k, lo, hi, name, round = true) => { if (!has(k)) return; const n = Number(input[k]); if (!Number.isFinite(n) || n < lo || n > hi) throw bad(`${name} must be a number from ${lo} to ${hi}`); c[k] = round ? Math.round(n) : n; };
  if (has("spot")) c.spot = pos(input.spot, "Stand spot");
  if (has("button")) c.button = pos(input.button, "Button");
  if (has("pressSpot")) c.pressSpot = pos(input.pressSpot, "Press spot");
  num("tolerance", 0, 8, "Drift allowed"); num("returnWaitSeconds", 0, 120, "Teleport wait"); num("walkMax", 0, 2000, "Walk back distance");
  num("pressEverySeconds", 3, 3600, "Press every"); num("clearSeconds", 0, 60, "Clear for"); num("maxWaitSeconds", 10, 3600, "Press anyway after");
  num("watchRadius", 3, 32, "Silverfish watch distance"); num("auraRange", 2, 6, "Kill Aura reach", false);
  num("noSpawnPresses", 1, 50, "Warn after presses"); num("stopAtLevel", 0, 10000, "Stop at level");
  if (has("returnCommand")) {
    const s = String(input.returnCommand ?? "").trim();
    if (s && (!s.startsWith("/") || s.length > 100)) throw bad("The return command must start with / (or be empty)");
    c.returnCommand = s;
  }
  for (const k of ["hostile", "neutral", "animals", "sweep"]) if (has(k)) c[k] = !!input[k];
  num("yTolerance", 0, 10, "Y level tolerance");
  num("trashWhenFree", 0, 35, "Trash when empty slots");
  num("trashAt", 1, 2304, "Trash at");
  if (has("trash")) c.trash = !!input.trash;
  for (const k of ["mobDrops", "sellHand", "storeFallback", "sharpBooks"]) if (has(k)) c[k] = !!input[k];
  if (has("sellHandCommand")) { const t = String(input.sellHandCommand ?? "").trim(); if (!t.startsWith("/") || t.length > 100) throw bad("The sell command must start with /"); c.sellHandCommand = t; }
  if (has("trashCommand")) { const t = String(input.trashCommand ?? "").trim(); if (!t.startsWith("/") || t.length > 100) throw bad("The trash command must start with /"); c.trashCommand = t; }
  if (has("trashItems")) {
    const list = [...new Set((typeof input.trashItems === "string" ? input.trashItems.split(/[\n,]+/) : input.trashItems || []).map(x => String(x).trim().toLowerCase().replace(/^minecraft:/, "").replace(/\s+/g, "_")).filter(Boolean))];
    const wrong = list.find(x => !/^[a-z0-9_]{1,64}$/.test(x));
    if (wrong) throw bad(`"${wrong}" isn't an item id. Use ids like rotten_flesh, bone, arrow.`);
    const gear = list.find(x => /(_pickaxe|_axe|_shovel|_hoe|_sword|_helmet|_chestplate|_leggings|_boots)$|^(totem_of_undying|shield|elytra|enchanted_book|bow|crossbow|trident|mace)$/.test(x));
    if (gear) throw bad(`${gear} is gear; it can't go in the trash list.`);
    c.trashItems = list.slice(0, 40);
  }
  if (has("protectNames")) c.protectNames = [...new Set((typeof input.protectNames === "string" ? input.protectNames.split(/[\n,]+/) : input.protectNames || []).map(x => String(x).trim()).filter(Boolean))].slice(0, 50);
  if (has("targets")) {
    const list = [...new Set((typeof input.targets === "string" ? input.targets.split(/[\n,]+/) : input.targets || []).map(x => String(x).trim().toLowerCase().replace(/^minecraft:/, "").replace(/\s+/g, "_")).filter(Boolean))];
    const wrong = list.find(x => !/^[a-z0-9_]{1,40}$/.test(x));
    if (wrong) throw bad(`"${wrong}" isn't a mob id. Use ids like zombie, skeleton, blaze.`);
    if (list.some(x => ["player", "villager", "wandering_trader", "iron_golem"].includes(x))) throw bad("Players, villagers and golems can't be targets.");
    c.targets = list.slice(0, 40);
  }
  if (has("pressMode")) { if (!MODES.includes(input.pressMode)) throw bad(`Press mode must be one of ${MODES.join(", ")}`); c.pressMode = input.pressMode; }
  return c;
}
// What a ready-to-run job still needs, or null.
function missing(c) {
  if (c.type === "grinder") {
    if (!c.spot) return "Set the mob grinder's stand spot first (stand the bot in the kill spot and press \"Stand spot is where the bot is now\").";
    if (!c.targets?.length && !c.hostile && !c.neutral && !c.animals) return "Pick which mobs the grinder kills (a list, or at least one group).";
    return null;
  }
  if (!c.spot) return "Set the stand spot first (stand the bot in the kill area and press \"Stand spot is where the bot is now\").";
  if (!c.button) return "Set the button (point the bot at it and press \"Button is the block the bot looks at\", or type it).";
  return null;
}
// A job another plugin already gave this bot (lower case), or null. Every job plugin
// registers itself in TorikBotShared.jobs, so this sees all of them.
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
  const all = () => get("xpfarm_jobs") || {};
  // Saved entry -> { type, infestation, grinder } (old flat entries are the infestation farm).
  const entry = id => { const e = all()[id] || {}; return e.type && TYPES.includes(e.type) ? e : { type: "infestation", infestation: Object.keys(e).length ? e : {} }; };
  const forType = (e, t) => ({ ...DEFAULTS, ...(t === "grinder" ? GRINDER_DEFAULTS : {}), ...(e[t] || {}), type: t });
  // The settings of the bot's current farm type (what the runner and farmTo use).
  const config = id => { const e = entry(id); return forType(e, e.type); };
  const configs = id => { const e = entry(id); return Object.fromEntries(TYPES.map(t => [t, forType(e, t)])); };
  // input.type picks which type's settings change (default: the current type) and makes it current.
  function setConfig(id, input = {}) {
    const a = all(), e = entry(id), t = input.type ?? e.type;
    if (!TYPES.includes(t)) throw bad(`Farm type must be one of ${TYPES.join(", ")}`);
    const { type, ...rest } = input;
    const v = validate(rest, forType(e, t)); delete v.type;
    a[id] = { ...e, type: t, [t]: v };
    put("xpfarm_jobs", a);
    return forType(a[id], t);
  }
  // A bot joining a job takes the settings a bot already doing it has (the owner: "when another bot
  // joins a job ... it takes existing settings", stand spot, button, mob list...). Only when the
  // new bot has none of its own; returns true when it copied.
  function adopt(fromId, toId) {
    const a = all();
    if (fromId === toId || !a[fromId] || (a[toId] && Object.keys(a[toId]).length)) return false;
    a[toId] = JSON.parse(JSON.stringify(a[fromId]));
    put("xpfarm_jobs", a);
    return true;
  }
  const running = () => get("xpfarm_running") || {};
  function setRunning(id, on) { const r = running(); if (on) r[id] = true; else delete r[id]; put("xpfarm_running", r); }
  // With the controller plugin the bot's Strict/Auto mode decides (null = it may farm).
  const otherJob = id => {
    const ctrl = globalThis.TorikBotShared?.controller;
    if (ctrl) return running()[id] ? null : ctrl.allows(id, "xpfarm");
    return jobElsewhere(id, "xpfarm");
  };
  return { config, configs, setConfig, adopt, running, setRunning, otherJob };
}
module.exports = { create, validate, missing, jobElsewhere, DEFAULTS, GRINDER_DEFAULTS, TYPES };
