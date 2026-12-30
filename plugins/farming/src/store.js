// Farms (settings key farming_farms), which bot works which farm (farming_bots) and what the
// farm chests held when a bot last opened them (farming_chest_counts).
// A farm holds all its settings, so a bot added to a farm another bot already works takes
// that farm's settings as they are (the owner's rule for jobs), and the bots split the area.
const { CROPS } = require("./crops");

const FARM_DEFAULTS = Object.freeze({
  name: "Farm",
  corner1: null,            // { x, y, z } one corner of the farm (the soil or crop level)
  corner2: null,            // the opposite corner
  farmAtNight: true,        // false: stops at night (delivers what it carries) and waits for day
  destination: "storage",   // storage = the storage network's dumpchest (Drop inventory rules) | chests = the farm chests below
  chests: [],               // [{ x, y, z }] farm chests (destination "chests")
  crops: {},                // { wheat: { on: true, target: 10000 } } target 0 = no limit
  freeSlots: 2,             // deliver when this many empty slots or fewer are left
  keepSeeds: 64,            // seeds of each kind it keeps for replanting (the rest is delivered)
  deliverIdleAt: 64,        // nothing ripe: deliver when it carries at least this many farm items
  returnCommand: "",        // e.g. /home farm: how it gets back from far away ("" = walk only)
  returnWaitSeconds: 10,
  walkMax: 200,             // walks back by itself when the farm is at most this far
  idleSeconds: 30,          // nothing ripe: look again after this long
  safeSpot: null,           // { x, y, z } where it waits out the night, outside the farm (null = /home)
  leaveAt: 11500,           // farming at night off: leaves the farm from this time of day (sunset 12000) until 0 (sunrise)
  layout: "rows",           // rows = one crop per row, alternating (1.1.0, the owner) | same = replant what grew there
  rowAxis: "auto"           // rows run along: auto (the longer side) | x | z
});
const DESTS = ["storage", "chests"];
const bad = msg => Object.assign(new Error(msg), { status: 400 });

function pos(v, name) {
  if (v === null || v === "" || v === undefined) return null;
  const parts = typeof v === "string" ? v.trim().split(/[\s,]+/) : [v.x, v.y, v.z];
  if (parts.every(p => p === "" || p == null)) return null;
  const [x, y, z] = parts.map(Number);
  if (parts.length < 3 || ![x, y, z].every(Number.isFinite)) throw bad(`${name} must be three numbers: x y z`);
  return { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) };
}
function posList(v, name) {
  const lines = typeof v === "string" ? v.split(/\n|;/) : Array.isArray(v) ? v : [];
  const out = [];
  for (const l of lines) { const p = pos(typeof l === "string" ? l : l, name); if (p && !out.some(q => q.x === p.x && q.y === p.y && q.z === p.z)) out.push(p); }
  if (out.length > 32) throw bad(`At most 32 ${name}s`);
  return out;
}
function validate(input = {}, base = FARM_DEFAULTS) {
  const c = { ...FARM_DEFAULTS, ...base, crops: { ...(base.crops || {}) } }, has = k => input[k] !== undefined;
  const int = (k, lo, hi, name) => { if (!has(k)) return; const n = Number(input[k]); if (!Number.isFinite(n) || n < lo || n > hi) throw bad(`${name} must be a number from ${lo} to ${hi}`); c[k] = Math.round(n); };
  if (has("name")) { const n = String(input.name).trim(); if (!n || n.length > 40) throw bad("The farm name is 1 to 40 characters"); c.name = n; }
  if (has("corner1")) c.corner1 = pos(input.corner1, "Corner 1");
  if (has("corner2")) c.corner2 = pos(input.corner2, "Corner 2");
  if (has("safeSpot")) c.safeSpot = pos(input.safeSpot, "Night safe spot");
  int("leaveAt", 9000, 13000, "Leave the farm at (time of day)");
  if (has("layout")) { if (!["rows", "same"].includes(input.layout)) throw bad("Layout must be rows or same"); c.layout = input.layout; }
  if (has("rowAxis")) { if (!["auto", "x", "z"].includes(input.rowAxis)) throw bad("Rows run along must be auto, x or z"); c.rowAxis = input.rowAxis; }
  if (c.corner1 && c.corner2 && (Math.abs(c.corner1.x - c.corner2.x) > 256 || Math.abs(c.corner1.z - c.corner2.z) > 256)) throw bad("A farm is at most 257 blocks across. Split a bigger one into two farms.");
  if (has("farmAtNight")) c.farmAtNight = !!input.farmAtNight;
  if (has("destination")) { if (!DESTS.includes(input.destination)) throw bad("Where crops go must be storage or chests"); c.destination = input.destination; }
  if (has("chests")) c.chests = posList(input.chests, "farm chest");
  int("freeSlots", 0, 30, "Empty slots"); int("keepSeeds", 0, 640, "Seeds kept"); int("deliverIdleAt", 1, 2304, "Deliver when idle at");
  int("returnWaitSeconds", 0, 120, "Teleport wait"); int("walkMax", 0, 5000, "Walk back distance"); int("idleSeconds", 5, 600, "Look again after");
  if (has("returnCommand")) {
    const s = String(input.returnCommand ?? "").trim();
    if (s && (!s.startsWith("/") || s.length > 100)) throw bad("The return command must start with / (or be empty)");
    c.returnCommand = s;
  }
  if (has("crops")) {
    if (typeof input.crops !== "object" || !input.crops) throw bad("crops must be an object");
    for (const [n, v] of Object.entries(input.crops)) {
      if (!CROPS[n]) throw bad(`Unknown crop ${n}`);
      const t = Number(v?.target ?? 0);
      if (!Number.isFinite(t) || t < 0 || t > 10000000) throw bad(`${CROPS[n].label}: the stock target is a number from 0 (no limit) up`);
      c.crops[n] = { on: !!v?.on, target: Math.round(t) };
    }
  }
  return c;
}
// What a farm still needs before a bot can work it, or null.
function missing(f) {
  if (!f.corner1 || !f.corner2) return "Set both corners of the farm first.";
  if (!Object.values(f.crops || {}).some(c => c.on)) return "Tick at least one crop to farm.";
  if (f.destination === "chests" && !f.chests.length) return "Add at least one farm chest, or send the crops to storage.";
  return null;
}
// A job another plugin already gave this bot, or null (every job plugin registers in TorikBotShared.jobs).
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
  function farmsRaw() {
    let f = get("farming_farms");
    if (!f || !Array.isArray(f.list) || !f.list.length) { f = { next: 2, list: [{ ...FARM_DEFAULTS, id: 1, name: "Farm 1" }] }; put("farming_farms", f); }
    return f;
  }
  const farms = () => farmsRaw().list.map(x => ({ ...FARM_DEFAULTS, ...x, crops: { ...(x.crops || {}) } }));
  const farm = id => farms().find(x => x.id === Number(id)) || null;
  function setFarm(id, input) {
    const all = farmsRaw(), i = all.list.findIndex(x => x.id === Number(id));
    if (i < 0) throw Object.assign(new Error("No such farm"), { status: 404 });
    all.list[i] = { ...validate(input, farm(id)), id: Number(id) };
    put("farming_farms", all);
    return all.list[i];
  }
  function addFarm(input = {}) {
    const all = farmsRaw(), id = all.next++;
    const f = { ...validate({ name: `Farm ${id}`, ...input }, FARM_DEFAULTS), id };
    all.list.push(f); put("farming_farms", all);
    return f;
  }
  function removeFarm(id) {
    const all = farmsRaw();
    if (Object.values(bots()).includes(Number(id))) throw Object.assign(new Error("Bots still work that farm. Stop them first."), { status: 409 });
    if (all.list.length <= 1) throw Object.assign(new Error("That's the only farm"), { status: 409 });
    all.list = all.list.filter(x => x.id !== Number(id)); put("farming_farms", all);
  }
  // bot id -> farm id, for the bots that are farming (so they carry on after a restart).
  const bots = () => get("farming_bots") || {};
  function setBot(id, farmId) { const b = bots(); if (farmId) b[id] = Number(farmId); else delete b[id]; put("farming_bots", b); }
  // Farm chest contents: "x,y,z" -> { item: count }, from the last time any bot opened it.
  const chestCounts = () => get("farming_chest_counts") || {};
  function setChestCount(k, counts) { const all = chestCounts(); all[k] = counts; put("farming_chest_counts", all); }
  // With the controller plugin the bot's Strict/Auto mode decides (null = it may farm too).
  const otherJob = id => {
    const ctrl = globalThis.TorikBotShared?.controller;
    if (ctrl) return bots()[id] ? null : ctrl.allows(id, "farming");
    return jobElsewhere(id, "farming");
  };
  // Crews on their own look after the fields of their base by themselves (base-farms.js), unless this is off.
  const bases = () => get("farming_bases")?.on !== false, setBases = on => put("farming_bases", { on });
  return { bases, setBases, farms, farm, setFarm, addFarm, removeFarm, bots, setBot, chestCounts, setChestCount, otherJob };
}
module.exports = { create, validate, missing, FARM_DEFAULTS };
