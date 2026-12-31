// Pens (settings key ranch_pens) and which bot works which pen (ranch_bots). A pen holds all
// its settings, so a bot added to a pen takes them as they are (the owner's rule for jobs).
const { ANIMALS } = require("./animals");

const PEN_DEFAULTS = Object.freeze({
  name: "Pen",
  corner1: null, corner2: null,   // { x, y, z } opposite corners of the pen floor, inside the fence
  gate: null,                     // { x, y, z } the fence gate it goes in through (null = there's an open way in)
  animals: {},                    // { cow: { on, keep, max, breed, kill, shear, targets: { beef: 5000 } } }
  chunkMax: 8,                    // most animals in one chunk (the server's own limit), counting every animal there
  protectNames: [],               // animals with these name tags are never touched
  freeSlots: 3,                   // deliver when this many empty slots or fewer are left
  deliverIdleAt: 64,              // nothing to do: deliver when it carries at least this many products
  feedCarry: 64,                  // feed of each kind it takes from storage at a time
  youngFeeds: 10,                 // feedings for each young animal that is fed; every one takes a tenth off the time it still needs
  youngFloor: 500,                // feed of a kind that stays in storage: under that the young get none of it
  foodRequests: true,             // also kills for meat when food is asked for, stock targets met or not
  workAtNight: false,
  leaveAt: 11500,                 // working at night off: out from this time of day until sunrise
  returnCommand: "",              // e.g. /home pen, when the pen is further than walkMax from home
  returnWaitSeconds: 10,
  walkMax: 200,
  idleSeconds: 20
});
const ANIMAL_DEFAULTS = Object.freeze({ on: false, keep: 4, max: 30, breed: true, kill: true, shear: true, feedYoung: false, targets: {} });
const bad = msg => Object.assign(new Error(msg), { status: 400 });

function pos(v, name) {
  if (v === null || v === undefined || v === "") return null;
  const parts = typeof v === "string" ? v.trim().split(/[\s,]+/) : [v.x, v.y, v.z];
  const n = parts.map(Number);
  if (parts.length !== 3 || parts.some(p => p === "" || p == null) || !n.every(Number.isFinite)) throw bad(`${name} must be three numbers: x y z`);
  return { x: Math.floor(n[0]), y: Math.floor(n[1]), z: Math.floor(n[2]) };
}
const num = (v, lo, hi, name) => { const n = Number(v); if (v === "" || v === null || !Number.isFinite(n) || n < lo || n > hi) throw bad(`${name} must be a number from ${lo} to ${hi}`); return Math.round(n); };

function validate(input = {}, base = PEN_DEFAULTS) {
  const c = { ...PEN_DEFAULTS, ...base, animals: { ...(base.animals || {}) } }, has = k => input[k] !== undefined;
  if (has("name")) { const n = String(input.name).trim(); if (!n || n.length > 40) throw bad("The pen name is 1 to 40 characters"); c.name = n; }
  if (has("corner1")) c.corner1 = pos(input.corner1, "Corner 1");
  if (has("corner2")) c.corner2 = pos(input.corner2, "Corner 2");
  if (has("gate")) c.gate = pos(input.gate, "The gate");
  if (c.corner1 && c.corner2 && (Math.abs(c.corner1.x - c.corner2.x) > 63 || Math.abs(c.corner1.z - c.corner2.z) > 63)) throw bad("A pen is at most 64 blocks across.");
  for (const k of ["workAtNight", "foodRequests"]) if (has(k)) c[k] = !!input[k];
  for (const [k, lo, hi, name] of [["chunkMax", 2, 500, "Most animals per chunk"], ["freeSlots", 1, 30, "Empty slots"], ["deliverIdleAt", 1, 2304, "Deliver when idle at"], ["feedCarry", 2, 576, "Feed to carry"], ["youngFeeds", 1, 40, "Feedings for each young animal"], ["youngFloor", 0, 10000000, "Feed to leave in storage"], ["leaveAt", 9000, 13000, "Leave the pen at (time of day)"],
    ["returnWaitSeconds", 0, 120, "Teleport wait"], ["walkMax", 0, 5000, "Walk back distance"], ["idleSeconds", 5, 600, "Look again after"]]) if (has(k)) c[k] = num(input[k], lo, hi, name);
  if (has("returnCommand")) {
    const s = String(input.returnCommand ?? "").trim();
    if (s && (!s.startsWith("/") || s.length > 100)) throw bad("The return command must start with / (or be empty)");
    c.returnCommand = s;
  }
  if (has("protectNames")) c.protectNames = [...new Set((typeof input.protectNames === "string" ? input.protectNames.split(/[\n,]+/) : input.protectNames || []).map(x => String(x).trim()).filter(Boolean))].slice(0, 50);
  if (has("animals")) {
    if (typeof input.animals !== "object" || !input.animals) throw bad("animals must be an object");
    for (const [n, v] of Object.entries(input.animals)) {
      if (!Object.hasOwn(ANIMALS, n)) throw bad(`Unknown animal ${n}`);
      const a = { ...ANIMAL_DEFAULTS, ...(c.animals[n] || {}) }, label = ANIMALS[n].label;
      a.targets = { ...a.targets };
      for (const k of ["on", "breed", "kill", "shear", "feedYoung"]) if (v?.[k] !== undefined) a[k] = !!v[k];
      if (v?.keep !== undefined) a.keep = num(v.keep, 2, 200, `${label}: breeding stock`);
      if (v?.max !== undefined) a.max = num(v.max, 2, 400, `${label}: most in the pen`);
      if (a.max < a.keep) throw bad(`${label}: the most in the pen can't be below the breeding stock (${a.keep})`);
      for (const [p, t] of Object.entries(v?.targets || {})) {
        if (!Object.hasOwn(ANIMALS[n].products, p)) throw bad(`${label} don't give ${p}`);
        a.targets[p] = num(t || 0, 0, 10000000, `${label}: ${ANIMALS[n].products[p].label} target`);
      }
      c.animals[n] = a;
    }
  }
  return c;
}
// What a pen still needs before a bot can work it, or null.
function missing(p) {
  if (!p.corner1 || !p.corner2) return "Set both corners of the pen first.";
  if (!Object.values(p.animals || {}).some(a => a.on)) return "Tick at least one animal.";
  return null;
}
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
  // Settings are read on every pass, so they are kept in memory (this plugin is the only writer).
  let state = null, working = null;
  const raw = () => {
    if (state) return state;
    const p = get("ranch_pens");
    state = p && Array.isArray(p.list) && p.list.length ? p : { next: 2, list: [{ ...PEN_DEFAULTS, id: 1, name: "Pen 1" }] };
    return state;
  };
  const save = () => put("ranch_pens", raw());
  const pens = () => raw().list.map(x => ({ ...PEN_DEFAULTS, ...x, animals: Object.fromEntries(Object.entries(x.animals || {}).map(([n, a]) => [n, { ...ANIMAL_DEFAULTS, ...a }])) }));
  const pen = id => pens().find(x => x.id === Number(id)) || null;
  function setPen(id, input) {
    const i = raw().list.findIndex(x => x.id === Number(id));
    if (i < 0) throw Object.assign(new Error("No such pen"), { status: 404 });
    raw().list[i] = { ...validate(input, pen(id)), id: Number(id) }; save();
    return raw().list[i];
  }
  function addPen(input = {}) {
    const all = raw(), id = all.next, p = { ...validate({ name: `Pen ${id}`, ...input }), id };
    all.next++; all.list.push(p); save();
    return p;
  }
  function removePen(id) {
    if (Object.values(bots()).includes(Number(id))) throw Object.assign(new Error("Bots still work that pen. Stop them first."), { status: 409 });
    if (raw().list.length <= 1) throw Object.assign(new Error("That's the only pen"), { status: 409 });
    raw().list = raw().list.filter(x => x.id !== Number(id)); save();
  }
  const bots = () => working || (working = get("ranch_bots") || {});
  function setBot(id, penId) { const b = { ...bots() }; if (penId) b[id] = Number(penId); else delete b[id]; working = b; put("ranch_bots", b); }
  // Meat asked for by hand or by another plugin and not delivered yet.
  const foodAsked = () => Math.max(0, Number(get("ranch_food_asked")) || 0);
  const setFoodAsked = n => put("ranch_food_asked", Math.max(0, Math.round(n)));
  // The storage bot keeps the Food chests filled from Storage. When they are low and Storage has
  // too little food to fill them, the missing amount is a food request. foods: names that count.
  function foodShort(foods) {
    const c = { enabled: true, min: 192, fill: 576, ...(get("food_chest_refill") || {}) };
    if (!c.enabled || !foods.length) return 0;
    try {
      const marks = foods.map(() => "?").join(",");
      const chests = db.prepare("SELECT id FROM chests WHERE role='food' AND enabled=1 AND last_scanned_at IS NOT NULL").all();
      const inChest = db.prepare(`SELECT COALESCE(SUM(count),0) AS n FROM chest_contents WHERE chest_id=? AND item_name IN (${marks})`);
      const missing = chests.map(x => inChest.get(x.id, ...foods).n).filter(n => n < c.min).reduce((t, n) => t + c.fill - n, 0);
      if (!missing) return 0;
      let have = 0;
      for (const table of ["chest_contents", "shulker_contents"]) have += db.prepare(`SELECT COALESCE(SUM(t.count),0) AS n FROM ${table} t JOIN chests c ON c.id=t.chest_id WHERE c.enabled=1 AND c.role IN ('storage','dropoff') AND t.item_name IN (${marks})`).get(...foods).n;
      return Math.max(0, missing - have);
    } catch { return 0; }   // no storage plugin (or an older one)
  }
  // The finished kits chest: a sword ordered on its own on the Kits page may lie there.
  const kitsChest = () => { const k = get("kits_config"); return k?.output === "chest" && k.outputChest ? k.outputChest : null; };
  const otherJob = id => {
    const ctrl = globalThis.TorikBotShared?.controller;
    if (ctrl) return bots()[id] ? null : ctrl.allows(id, "ranch");
    return jobElsewhere(id, "ranch");
  };
  return { pens, pen, setPen, addPen, removePen, bots, setBot, otherJob, foodAsked, setFoodAsked, foodShort, kitsChest };
}
module.exports = { create, validate, missing, PEN_DEFAULTS, ANIMAL_DEFAULTS };
