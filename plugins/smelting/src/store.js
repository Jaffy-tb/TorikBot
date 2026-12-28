// Smelting settings, rules and furnaces, kept as JSON in core's settings table.
const recipes = require("./recipes");
const DEFAULTS = {
  enabled: true,            // the automatic checks (Run now works either way)
  intervalSeconds: 60,      // how often to look for work when the queue is idle
  perFurnace: 64,           // most items loaded into one furnace at a time (1-64)
  fuels: ["coal", "charcoal"],   // in order of preference
  dumpChestName: "dumpchest",    // smelted items go here for the storage bot to sort
  collectMinutes: 10,       // also collect a part-done furnace after this long
  maxFurnaces: 12,          // furnaces visited in one run
  customRecipes: [],
  source: "network",        // where input and fuel come from: "network" (every Storage chest) or "chest"
  sourceChestId: null,      // the chosen chest when source is "chest"
  botId: null               // the smelting bot; null = the storage bot
};
const TYPES = ["all", "keep", "order"];
function create(db) {
  const get = (key, fallback) => { try { const v = db.prepare("SELECT value FROM settings WHERE key=?").get(key)?.value; return v ? JSON.parse(v) : fallback; } catch { return fallback; } };
  const put = (key, value) => db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(key, JSON.stringify(value));
  const clampInt = (v, lo, hi, d) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
  const item = v => String(v || "").trim().toLowerCase().replace(/^minecraft:/, "").replace(/[^a-z0-9_*]/g, "");

  function config() { const c = { ...DEFAULTS, ...get("smelting_config", {}) }; recipes.setCustom(c.customRecipes); return c; }
  function setConfig(input = {}) {
    const c = config();
    if (input.enabled !== undefined) c.enabled = !!input.enabled;
    if (input.intervalSeconds !== undefined) c.intervalSeconds = clampInt(input.intervalSeconds, 15, 3600, 60);
    if (input.perFurnace !== undefined) c.perFurnace = clampInt(input.perFurnace, 1, 64, 64);
    if (input.collectMinutes !== undefined) c.collectMinutes = clampInt(input.collectMinutes, 1, 120, 10);
    if (input.maxFurnaces !== undefined) c.maxFurnaces = clampInt(input.maxFurnaces, 1, 64, 12);
    if (input.dumpChestName !== undefined) c.dumpChestName = String(input.dumpChestName || "").trim().slice(0, 60) || "dumpchest";
    if (input.source !== undefined) c.source = input.source === "chest" ? "chest" : "network";
    if (input.sourceChestId !== undefined) { const n = Math.floor(Number(input.sourceChestId)); c.sourceChestId = Number.isFinite(n) && n > 0 ? n : null; }
    if (c.source === "chest" && !c.sourceChestId) throw Object.assign(new Error("Pick the chest to take items from"), { status: 400 });
    if (input.botId !== undefined) { const n = input.botId === null || input.botId === "" ? null : Math.floor(Number(input.botId)); c.botId = Number.isFinite(n) ? n : null; }
    if (Array.isArray(input.fuels)) c.fuels = [...new Set(input.fuels.filter(k => recipes.FUEL_KEYS.includes(k)))];
    if (Array.isArray(input.customRecipes)) c.customRecipes = input.customRecipes.slice(0, 100).map(r => ({ input: item(r.input), output: item(r.output),
      kinds: (Array.isArray(r.kinds) && r.kinds.length ? r.kinds : ["furnace"]).filter(k => recipes.KINDS.includes(k)) })).filter(r => r.input && r.output && r.input !== r.output);
    put("smelting_config", c); recipes.setCustom(c.customRecipes); return c;
  }

  function rules() { return get("smelting_rules", []); }
  function saveRules(list) { put("smelting_rules", list); return list; }
  function addRule(input = {}) {
    config();
    const type = String(input.type || "");
    if (!TYPES.includes(type)) throw Object.assign(new Error("Rule type must be all, keep or order"), { status: 400 });
    const r = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), type, enabled: true, createdAt: new Date().toISOString(), smelted: 0 };
    if (type === "all") {
      r.input = item(input.input);
      const rec = recipes.byInput(r.input);
      if (!rec) throw Object.assign(new Error(`Don't know how to smelt "${r.input}". Add it under Extra recipes first.`), { status: 400 });
      r.output = rec.output;
      if (rules().some(x => x.type === "all" && x.input === r.input)) throw Object.assign(new Error("There's already an always-smelt rule for that item"), { status: 409 });
    } else {
      r.output = item(input.output);
      const from = recipes.byOutput(r.output);
      if (!from.length) throw Object.assign(new Error(`Nothing smelts into "${r.output}". Add a recipe under Extra recipes first.`), { status: 400 });
      r.input = input.input && input.input !== "*" ? item(input.input) : "*";
      if (r.input !== "*" && !from.some(x => x.input === r.input)) throw Object.assign(new Error(`${r.input} doesn't smelt into ${r.output}`), { status: 400 });
      if (type === "keep") {
        r.target = clampInt(input.target, 1, 1000000, 0);
        if (!r.target) throw Object.assign(new Error("Give the amount to keep"), { status: 400 });
        if (rules().some(x => x.type === "keep" && x.output === r.output)) throw Object.assign(new Error("There's already a keep-stock rule for that item; change its amount instead"), { status: 409 });
      } else {
        r.amount = clampInt(input.amount, 1, 1000000, 0);
        if (!r.amount) throw Object.assign(new Error("Give how many to smelt"), { status: 400 });
        r.loaded = 0; r.collected = 0; r.status = "waiting";
      }
    }
    saveRules([...rules(), r]); return r;
  }
  function updateRule(id, input = {}) {
    const list = rules(); const r = list.find(x => x.id === id);
    if (!r) throw Object.assign(new Error("No such rule"), { status: 404 });
    if (input.enabled !== undefined) r.enabled = !!input.enabled;
    if (r.type === "keep" && input.target !== undefined) r.target = clampInt(input.target, 1, 1000000, r.target);
    if (r.type === "order" && input.amount !== undefined) { r.amount = clampInt(input.amount, 1, 1000000, r.amount); if (r.status === "done" && r.collected < r.amount) r.status = "waiting"; }
    saveRules(list); return r;
  }
  function removeRule(id) { saveRules(rules().filter(x => x.id !== id)); }

  function furnaces() { return get("smelting_furnaces", []); }
  function saveFurnaces(list) { put("smelting_furnaces", list); return list; }
  function addFurnace({ x, y, z, kind }) {
    [x, y, z] = [x, y, z].map(v => Math.floor(Number(v)));
    if (![x, y, z].every(Number.isFinite)) throw Object.assign(new Error("Give whole-number coordinates"), { status: 400 });
    const list = furnaces();
    const found = list.find(f => f.x === x && f.y === y && f.z === z);
    if (found) { if (kind && recipes.KINDS.includes(kind)) found.kind = kind; saveFurnaces(list); return { furnace: found, added: false }; }
    const f = { id: (list.reduce((m, f) => Math.max(m, f.id), 0) || 0) + 1, x, y, z, kind: recipes.KINDS.includes(kind) ? kind : "furnace", enabled: true, state: null };
    saveFurnaces([...list, f]); return { furnace: f, added: true };
  }
  function updateFurnace(id, patch) {
    const list = furnaces(); const f = list.find(x => x.id === Number(id));
    if (!f) throw Object.assign(new Error("No such furnace"), { status: 404 });
    if (patch.enabled !== undefined) f.enabled = !!patch.enabled;
    if (patch.state !== undefined) f.state = patch.state;
    if (patch.kind && recipes.KINDS.includes(patch.kind)) f.kind = patch.kind;
    if (patch.problem !== undefined) f.problem = patch.problem;
    saveFurnaces(list); return f;
  }
  function removeFurnace(id) { saveFurnaces(furnaces().filter(f => f.id !== Number(id))); }

  function status() { return get("smelting_status", {}); }
  function setStatus(s) { put("smelting_status", { ...status(), ...s }); }
  return { config, setConfig, rules, saveRules, addRule, updateRule, removeRule, furnaces, saveFurnaces, addFurnace, updateFurnace, removeFurnace, status, setStatus };
}
module.exports = { create, DEFAULTS };
