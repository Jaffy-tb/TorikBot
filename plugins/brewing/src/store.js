// Auto brewing settings, orders and learned potion ids, kept as JSON in core's settings table.
const R = require("./recipes");
const DEFAULTS = Object.freeze({
  botId: null,              // the bot that brews (not the storage bot)
  stands: [],               // [{ x, y, z }] brewing stands it uses (one load of 3 bottles each at a time)
  findStands: true,         // also look for brewing stands nearby (around the water and the bot) and add them
  findRadius: 16,           // how far it looks
  reusePotions: true,       // finish potions from storage that are part-way to the order (Fire Resistance -> splash), and use finished ones
  water: null,              // { x, y, z } a still water source block or a water cauldron
  output: "storage",        // storage (into the dumpchest; the storage bot sorts it) | chest (outputChest)
  outputChest: null,        // { x, y, z }
  askCrafting: true,        // ask the crafting plugin for what's missing (glass bottles, blaze powder, fermented spider eyes ...)
  askSmelting: true,        // ask the smelting plugin for smeltable things (glass for bottles when no controller does it)
  shortCheckMinutes: 5,     // how often a short order looks again
  keepFree: 2               // inventory slots kept free
});
const MODES = { output: ["storage", "chest"] };
const VARIANTS = ["base", "long", "strong"];
const bad = msg => Object.assign(new Error(msg), { status: 400 });
function pos(v, name) {
  if (v === null || v === "" || v === undefined) return null;
  const parts = typeof v === "string" ? v.trim().split(/[\s,]+/) : [v.x, v.y, v.z];
  if (parts.every(p => p === "" || p == null)) return null;
  const [x, y, z] = parts.map(Number);
  if (![x, y, z].every(Number.isFinite)) throw bad(`${name} must be three numbers: x y z`);
  return { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) };
}
const same = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z;
function validate(input = {}, base = DEFAULTS) {
  const c = { ...DEFAULTS, ...base }, has = k => input[k] !== undefined;
  const num = (k, lo, hi, name) => { if (!has(k)) return; const n = Number(input[k]); if (!Number.isFinite(n) || n < lo || n > hi) throw bad(`${name} must be a number from ${lo} to ${hi}`); c[k] = Math.round(n); };
  if (has("botId")) c.botId = input.botId === null || input.botId === "" ? null : Number(input.botId);
  if (has("water")) c.water = pos(input.water, "Water");
  if (has("outputChest")) c.outputChest = pos(input.outputChest, "Output chest");
  if (has("stands")) {
    const list = (Array.isArray(input.stands) ? input.stands : String(input.stands || "").split(/[;\n]+/)).map(s => pos(s, "Brewing stand")).filter(Boolean);
    c.stands = list.filter((p, i) => list.findIndex(q => same(p, q)) === i).slice(0, 16);
  }
  for (const k of ["askCrafting", "askSmelting", "findStands", "reusePotions"]) if (has(k)) c[k] = !!input[k];
  for (const [k, list] of Object.entries(MODES)) if (has(k)) { if (!list.includes(input[k])) throw bad(`${k} must be one of ${list.join(", ")}`); c[k] = input[k]; }
  num("shortCheckMinutes", 1, 240, "Look again every"); num("keepFree", 1, 20, "Free slots"); num("findRadius", 4, 48, "Search radius");
  return c;
}
function missing(c) {
  if (c.botId == null) return "Pick the bot that brews.";
  if (!c.stands.length && !c.findStands) return "Add at least one brewing stand (point the bot at it and press \"Add the stand the bot looks at\"), or let it look for stands nearby.";
  if (!c.water) return "Set the water (a still water source block or a water cauldron) the bot fills bottles at.";
  if (c.output === "chest" && !c.outputChest) return "Set the output chest, or send finished potions to storage.";
  return null;
}

// long_healing_splash_potion: what the Progress page calls it.
const idOf = o => `${!o.variant || o.variant === "base" ? "" : `${o.variant}_`}${o.potion}_${!o.form || o.form === "drink" ? "" : `${o.form}_`}potion`.toLowerCase();
function create(db) {
  const get = key => { try { return JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(key)?.value || "null"); } catch { return null; } };
  const put = (key, v) => db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(key, JSON.stringify(v));
  const config = () => ({ ...DEFAULTS, ...(get("brewing_config") || {}) });
  function setConfig(input) { const c = validate(input, config()); put("brewing_config", c); return c; }
  const running = () => !!get("brewing_running");
  const setRunning = on => put("brewing_running", !!on);

  // Orders: [{ id, potion, variant, form, count, made, status, message, retryAt, asks, at }] in run order.
  const orders = () => get("brewing_orders") || [];
  const saveOrders = list => put("brewing_orders", list);
  // The potion part of an order or a keep rule: { potion, variant, form }, checked.
  function potionOf({ potion, variant = "base", form = "drink" }) {
    const p = String(potion || "").trim().toLowerCase().replace(/^potion of /, "").replace(/[\s-]+/g, "_");
    if (!R.POTIONS[p]) throw bad(`"${potion ?? ""}" isn't a potion this plugin brews`);
    if (!VARIANTS.includes(variant)) throw bad("Strength must be normal, long (redstone) or II (glowstone)");
    try { R.plan({ potion: p, variant, form }); } catch (e) { throw bad(e.message.replace(/^./, m => m.toUpperCase())); }
    return { potion: p, variant, form };
  }
  // chest/rule: orders a keep rule makes go into the rule's chest.
  function addOrder({ count = 3, chest = null, rule = null, ...what }) {
    const pt = potionOf(what);
    const n = Math.floor(Number(count));
    if (!Number.isFinite(n) || n < 1 || n > 1000) throw bad("How many must be from 1 to 1000.");
    const list = orders(), id = list.reduce((m, o) => Math.max(m, o.id), 0) + 1;
    list.push({ id, ...pt, count: n, made: 0, status: "queued", message: "", retryAt: null, asks: {}, chest, rule, at: Date.now() });
    saveOrders(list);
    return list.at(-1);
  }

  // Keep rules: keep a chest stocked with a potion, "keep N" or "keep the
  // chest full", looked at every everyMinutes (10). [{ id, potion, variant, form, chest, keep,
  // full, everyMinutes, enabled, lastCheck, lastSeen, note }]
  const rules = () => get("brewing_rules") || [];
  const saveRules = list => put("brewing_rules", list);
  function addRule({ chest, keep = 0, full = false, everyMinutes = 10, ...what }) {
    const pt = potionOf(what), at = pos(chest, "Chest");
    if (!at) throw bad("Set the chest to keep stocked (x y z, or point the bot at it).");
    const k = Math.floor(Number(keep)), m = Math.floor(Number(everyMinutes));
    if (!full && (!Number.isFinite(k) || k < 1 || k > 1000)) throw bad("How many to keep must be from 1 to 1000 (or tick \"keep it full\").");
    if (!Number.isFinite(m) || m < 1 || m > 1440) throw bad("Check every must be 1 to 1440 minutes.");
    const list = rules(), id = list.reduce((x, r) => Math.max(x, r.id), 0) + 1;
    list.push({ id, ...pt, chest: at, keep: full ? 0 : k, full: !!full, everyMinutes: m, enabled: true, lastCheck: 0, lastSeen: null, note: "" });
    saveRules(list);
    return list.at(-1);
  }
  function updateRule(id, patch) { const list = rules(), r = list.find(x => x.id === id); if (!r) return null; Object.assign(r, patch); saveRules(list); return r; }
  function removeRule(id) { const list = rules(); const next = list.filter(r => r.id !== id); if (next.length === list.length) return false; saveRules(next); return true; }
  const dueRules = (t = Date.now()) => rules().filter(r => r.enabled && t - (r.lastCheck || 0) >= r.everyMinutes * 60000);
  const nextRuleAt = () => rules().filter(r => r.enabled).reduce((m, r) => Math.min(m, (r.lastCheck || 0) + r.everyMinutes * 60000), Infinity);
  function updateOrder(id, patch) { const list = orders(), o = list.find(x => x.id === id); if (!o) return null; globalThis.TorikBotShared?.tally?.(config().botId, "made", idOf(o), patch.made - o.made); Object.assign(o, patch); saveOrders(list); return o; }
  function removeOrder(id) { const list = orders(); const next = list.filter(o => o.id !== id); if (next.length === list.length) return false; saveOrders(next); return true; }
  // The first order that can run now; one waiting for ingredients steps aside until retryAt.
  const due = (o, t) => ["queued", "running"].includes(o.status) || (o.status === "waiting" && !(o.retryAt > t));
  const nextOrder = (t = Date.now()) => orders().find(o => due(o, t)) || null;
  const nextDue = () => orders().filter(o => o.status === "waiting" && o.retryAt).reduce((m, o) => Math.min(m, o.retryAt), Infinity);

  // Potion ids the bot saw itself ({ name: id }): the translator may number them differently.
  const potionIds = () => get("brewing_potion_ids") || {};
  function learnId(name, id) {
    const all = potionIds();
    if (all[name] === id) return;
    for (const [k, v] of Object.entries(all)) if (v === id) delete all[k];
    all[name] = id; put("brewing_potion_ids", all);
  }
  // Stands found by searching: added to the list (up to 16), ones that are gone taken off.
  function addStands(list) {
    const c = config(), have = c.stands.slice(), added = [];
    for (const p of list) if (have.length < 16 && !have.some(q => same(p, q))) { have.push({ x: p.x, y: p.y, z: p.z }); added.push(p); }
    if (added.length) put("brewing_config", { ...c, stands: have });
    return added;
  }
  function dropStand(p) { const c = config(); put("brewing_config", { ...c, stands: c.stands.filter(q => !same(p, q)) }); }
  // Potions in Storage chests (storage index): [{ chest, item: { name, count, components, customName } }].
  function storagePotions() {
    const has = t => { try { return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t); } catch { return false; } };
    if (!has("chest_contents") || !has("chests")) return [];
    try {
      return db.prepare("SELECT cc.count, cc.item_name, cc.item_json, c.id, c.x, c.y, c.z, c.name, c.detected_name FROM chest_contents cc JOIN chests c ON c.id=cc.chest_id WHERE cc.item_name IN ('potion','splash_potion','lingering_potion') AND c.enabled=1 AND c.role='storage'").all()
        .map(r => { let d = {}; try { d = JSON.parse(r.item_json) || {}; } catch {} return { chest: { id: r.id, x: r.x, y: r.y, z: r.z, name: r.name, detected_name: r.detected_name }, item: { name: r.item_name, count: r.count || 1, components: Array.isArray(d.components) ? d.components : [], customName: d.customName || null, customLore: (d.lore || []).filter(Boolean), enchants: d.enchants || [] } }; });
    } catch { return []; }
  }
  const lastRun = () => get("brewing_last");
  const setLast = v => put("brewing_last", v);
  return { config, setConfig, addStands, dropStand, storagePotions, rules, addRule, updateRule, removeRule, dueRules, nextRuleAt, running, setRunning, orders, addOrder, updateOrder, removeOrder, nextOrder, nextDue, potionIds, learnId, lastRun, setLast, db };
}
module.exports = { create, idOf, validate, missing, DEFAULTS, VARIANTS };
