const { fromRule } = require("./turns");
// Crafting settings (settings key crafting_config) and the order queue (crafting_orders).
const DEFAULTS = { source: "network", botId: null, supplyChestId: null, table: null, paused: false, clickDelayMs: 250, tableRadius: 16, dumpChestName: "dumpchest",
  condenser: null, condenserKeepBlocks: 1728 };
// Buying from the server's shop (buying.js): off until switched on. keep: of the item to sell, always left in
// storage (below what the condenser leaves, so the condenser can't use up what purchases need).
// daily: at most this many of them a day.
const BUY = { enabled: false, sell: "diamond_block", keep: 1024, daily: 64, always: [], never: [] };

function create(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS crafting_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item TEXT NOT NULL,
    count INTEGER NOT NULL,
    made INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'queued',
    message TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP)`);
  // 'waiting' orders wait for the controller plugin to get missing ingredients; wait holds
  // { requests: [ids], rounds, doneAt } as JSON.
  try { db.exec("ALTER TABLE crafting_orders ADD COLUMN wait TEXT"); } catch {}
  // Orders queued by a standing rule: { id, reserve: { item: n held back } } as JSON.
  try { db.exec("ALTER TABLE crafting_orders ADD COLUMN rule TEXT"); } catch {}
  // Orders another plugin asked for (shared.crafting.request), e.g. "librarian".
  try { db.exec("ALTER TABLE crafting_orders ADD COLUMN requester TEXT"); } catch {}
  // What it's for, when the asker said so (purpose.js), e.g. "trade".
  try { db.exec("ALTER TABLE crafting_orders ADD COLUMN purpose TEXT"); } catch {}
  // A restart in the middle of an order: it starts again from what was already made.
  db.prepare("UPDATE crafting_orders SET status='queued', message='Restarted; continuing' WHERE status='running'").run();
  // A restart starts the retry timers over: waiting orders re-check and ask again right away
  // (the controller's cooldowns also start clean after a restart).
  for (const o of db.prepare("SELECT id, wait FROM crafting_orders WHERE status='waiting'").all()) {
    let w = null; try { w = JSON.parse(o.wait || "null"); } catch {}
    if (w) db.prepare("UPDATE crafting_orders SET wait=? WHERE id=?").run(JSON.stringify({ ...w, rounds: 0, doneAt: w.doneAt ? 1 : null, retryAt: w.retryAt ? 1 : null }), o.id);
  }

  const get = key => { try { return JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(key)?.value || "null"); } catch { return null; } };
  const put = (key, v) => db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(key, JSON.stringify(v));

  function config() { const c = get("crafting_config") || {}; return { ...DEFAULTS, ...c, buy: { ...BUY, ...(c.buy || {}) } }; }
  function setConfig(input = {}) {
    const c = config();
    if ("botId" in input) c.botId = input.botId == null || input.botId === "" ? null : Number(input.botId);
    if ("supplyChestId" in input) c.supplyChestId = input.supplyChestId == null || input.supplyChestId === "" ? null : Number(input.supplyChestId);
    if ("table" in input) {
      const t = input.table;
      c.table = t && [t.x, t.y, t.z].every(v => v !== "" && v != null && Number.isInteger(Number(v))) ? { x: Number(t.x), y: Number(t.y), z: Number(t.z) } : null;
    }
    if ("condenser" in input) {
      const t = input.condenser, was = JSON.stringify(c.condenser);
      c.condenser = t && [t.x, t.y, t.z].every(v => v !== "" && v != null && Number.isInteger(Number(v))) ? { x: Number(t.x), y: Number(t.y), z: Number(t.z) } : null;
      // Another condenser starts over with its small test batch.
      if (JSON.stringify(c.condenser) !== was) put("crafting_condenser", {});
    }
    if ("condenserKeepBlocks" in input) { const k = num(input.condenserKeepBlocks, 0, 10000000); if (k == null) throw bad(400, "Diamond blocks to keep must be 0 or more"); c.condenserKeepBlocks = k; }
    if (input.buy && typeof input.buy === "object") {
      const b = input.buy, names = v => [...new Set((Array.isArray(v) ? v : String(v || "").split(/[,;\n]+/)).map(x => String(x).trim().toLowerCase().replace(/^minecraft:/, "").replace(/\s+/g, "_")).filter(x => /^[a-z0-9_]+$/.test(x)))].slice(0, 200);
      if ("enabled" in b) c.buy.enabled = !!b.enabled;
      if ("sell" in b) { const [n] = names(b.sell); if (!n) throw bad(400, "Which item should be sold for money?"); c.buy.sell = n; }
      if ("keep" in b) { const k = num(b.keep, 0, 10000000); if (k == null) throw bad(400, "How many to always keep must be 0 or more"); c.buy.keep = k; }
      if ("daily" in b) { const k = num(b.daily, 0, 10000000); if (k == null) throw bad(400, "The daily limit must be 0 or more"); c.buy.daily = k; }
      if ("always" in b) c.buy.always = names(b.always);
      if ("never" in b) c.buy.never = names(b.never);
    }
    if ("source" in input) c.source = input.source === "supply" ? "supply" : "network";
    if ("paused" in input) c.paused = !!input.paused;
    if ("clickDelayMs" in input) c.clickDelayMs = Math.max(50, Math.min(1500, Math.round(Number(input.clickDelayMs) || DEFAULTS.clickDelayMs)));
    if ("tableRadius" in input) c.tableRadius = Math.max(4, Math.min(32, Math.round(Number(input.tableRadius) || DEFAULTS.tableRadius)));
    if ("dumpChestName" in input) c.dumpChestName = String(input.dumpChestName || "").trim().slice(0, 40) || DEFAULTS.dumpChestName;
    put("crafting_config", c);
    // New limits: purchases that wait for tomorrow or for more to sell look again now.
    if (input.buy) for (const o of waiting()) if (ruleOf(o)?.type === "buy") update(o.id, { status: "queued", message: "The buying settings changed; looking again", wait: { ...waitOf(o), until: null } });
    return c;
  }

  // The Matter Condenser: { pending: blocks put in and not collected yet, phase, proven, stopped }.
  const condenserState = () => get("crafting_condenser") || {};
  const setCondenserState = s => put("crafting_condenser", s);
  // Buying: { day, sold: sold that day, worth: what one brought last time, stopped }.
  const buyingState = () => get("crafting_buying") || {};
  const setBuyingState = s => put("crafting_buying", s);
  // What the storage plugin has registered at a position ("storage", "ignore", ...), or null.
  function chestRoleAt(p) { try { return db.prepare("SELECT role FROM chests WHERE x=? AND y=? AND z=? AND enabled=1").get(p.x, p.y, p.z)?.role || null; } catch { return null; } }

  const orders = (limit = 100) => db.prepare("SELECT * FROM crafting_orders ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END, id DESC LIMIT ?").all(limit)
    .sort((a, b) => (rank(a) - rank(b)) || (rank(a) < 3 ? a.id - b.id : b.id - a.id));
  const rank = o => o.status === "running" ? 0 : o.status !== "queued" && o.status !== "waiting" ? 3 : fromRule(o) ? 2 : 1;
  const order = id => db.prepare("SELECT * FROM crafting_orders WHERE id=?").get(id);
  // Orders a crash or a lost connection stopped in the middle of a round.
  const interrupted = () => db.prepare("SELECT * FROM crafting_orders WHERE status<>'running' AND wait LIKE '%\"round\":%' ORDER BY id").all();
  const waiting = () => db.prepare("SELECT * FROM crafting_orders WHERE status='waiting' ORDER BY id").all();
  const waitOf = o => { try { return JSON.parse(o?.wait || "null"); } catch { return null; } };
  function add(item, count, rule = null, requester = null, purpose = null) {
    const r = db.prepare("INSERT INTO crafting_orders(item,count,rule,requester,purpose) VALUES(?,?,?,?,?)").run(item, count, rule ? JSON.stringify(rule) : null, requester, purpose);
    return order(r.lastInsertRowid);
  }
  const ruleOf = o => { try { return JSON.parse(o?.rule || "null"); } catch { return null; } };
  const failedToday = () => db.prepare("SELECT * FROM crafting_orders WHERE status='failed' AND updated_at > datetime('now','-1 day') ORDER BY id").all();
  const active = () => db.prepare("SELECT * FROM crafting_orders WHERE status IN ('queued','waiting','running')").all();

  // Standing rules (settings key crafting_rules): { id, type: all|keep, output, keep, target, enabled }.
  const bad = (status, message) => Object.assign(new Error(message), { status });
  const num = (v, lo, hi) => { const n = Math.floor(Number(v)); return Number.isSafeInteger(n) && n >= lo && n <= hi ? n : null; };
  function rules() { return get("crafting_rules") || []; }
  function saveRules(list) { put("crafting_rules", list); return list; }
  function addRule({ type, output, keep, target }) {
    if (!["all", "keep"].includes(type)) throw bad(400, "Rule type must be all or keep");
    const r = { id: `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, type, output, enabled: true, createdAt: new Date().toISOString() };
    if (type === "all") {
      r.keep = keep === "" || keep == null ? 0 : num(keep, 0, 10000000);
      if (r.keep == null) throw bad(400, "How many of the ingredient to keep? (0 or more)");
      if (rules().some(x => x.type === "all" && x.output === output)) throw bad(409, "There's already a craft-all rule for that item; change its amount instead");
    } else {
      r.target = num(target, 1, 10000000);
      if (!r.target) throw bad(400, "How many to keep in stock? (1 or more)");
      if (rules().some(x => x.type === "keep" && x.output === output)) throw bad(409, "There's already a keep-in-stock rule for that item; change its amount instead");
    }
    saveRules([...rules(), r]); return r;
  }
  function updateRule(id, input = {}) {
    const list = rules(); const r = list.find(x => x.id === id);
    if (!r) throw bad(404, "No such rule");
    if ("enabled" in input) r.enabled = !!input.enabled;
    if (r.type === "all" && "keep" in input) { const k = num(input.keep, 0, 10000000); if (k == null) throw bad(400, "Keep must be 0 or more"); r.keep = k; }
    if (r.type === "keep" && "target" in input) { const t = num(input.target, 1, 10000000); if (!t) throw bad(400, "Amount must be 1 or more"); r.target = t; }
    saveRules(list); return r;
  }
  function removeRule(id) { const before = rules().length; saveRules(rules().filter(x => x.id !== id)); return rules().length < before; }
  function update(id, fields) {
    const keys = Object.keys(fields).filter(k => ["made", "count", "status", "message", "wait"].includes(k));
    if (!keys.length) return;
    if (fields.made > 0) { const o = order(id); if (o) globalThis.TorikBotShared?.tally?.(config().botId, "made", o.item, fields.made - o.made); }
    const val = k => k === "wait" ? (fields.wait == null ? null : JSON.stringify(fields.wait)) : fields[k];
    db.prepare(`UPDATE crafting_orders SET ${keys.map(k => `${k}=?`).join(",")}, updated_at=CURRENT_TIMESTAMP WHERE id=?`).run(...keys.map(val), id);
  }
  const remove = id => db.prepare("DELETE FROM crafting_orders WHERE id=? AND status<>'running'").run(id).changes > 0;
  const clearFinished = () => db.prepare("DELETE FROM crafting_orders WHERE status IN ('done','failed','cancelled')").run().changes;
  function retry(id) {
    const o = order(id); if (!o || !["failed", "cancelled"].includes(o.status)) return false;
    const round = waitOf(o)?.round;   // what it made before it was cut off still has to be counted
    update(id, { status: "queued", message: null, wait: round ? { round } : null });
    return true;
  }

  return { config, setConfig, condenserState, setCondenserState, buyingState, setBuyingState, chestRoleAt, orders, order, interrupted, waiting, waitOf, add, update, remove, clearFinished, retry,
    ruleOf, active, failedToday, rules, addRule, updateRule, removeRule };
}

module.exports = { create, DEFAULTS, BUY };
