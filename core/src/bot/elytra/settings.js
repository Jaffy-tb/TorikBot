"use strict";
// Settings → General → Flying → long trips with an elytra. Off from the start.
//   elytra: { on, bots: [ids] (only these; left out: all), rest: { until, why } }
//   elytra_plate_<bot>: the chestplate it took off for a flight, put on again also after a restart
const { EventEmitter } = require("events");
const KEY = "elytra", KEY_PLATE = "elytra_plate_", HOUR = 3600000;
const events = new EventEmitter();
let dbOf = () => require("../../database/database"), now = () => Date.now(), cache = null, listens = false;
const read = key => { try { return JSON.parse(dbOf().prepare("SELECT value FROM settings WHERE key=?").get(key)?.value || "{}") || {}; } catch { return {}; } };
const write = (key, v) => { try { dbOf().prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(key, JSON.stringify(v)); } catch {} };
const ids = v => Array.isArray(v) ? v.map(Number).filter(Number.isFinite) : null;
function load() {
  if (cache) return cache;
  if (!listens) { listens = true; try { dbOf().onOtherWrite?.(KEY, () => { cache = null; events.emit("change"); }); } catch {} }   // changed in another thread
  const k = read(KEY); return cache = { on: k.on === true, bots: ids(k.bots), rest: k.rest?.until ? k.rest : null };
}
function save() { const { on, bots, rest } = cache; write(KEY, { on, ...(bots ? { bots } : {}), ...(rest ? { rest } : {}) }); events.emit("change"); }
const resting = () => { const r = load().rest; return r && now() < r.until ? r : null; };
const allows = id => { const s = load(); return s.on && (!s.bots || s.bots.includes(Number(id))); };
function choose({ on, bots } = {}) {
  if (typeof on !== "boolean") throw new Error("Long trips with an elytra are on or off.");
  if (bots != null && !Array.isArray(bots)) throw new Error("Bots are given as a list of their numbers.");
  cache = { on, bots: ids(bots), rest: null }; save();
}
// Something went wrong: no bot takes off until then, or until somebody chooses again.
function rest(why, ms) { load().rest = { until: now() + ms, why }; save(); }
const plate = id => read(KEY_PLATE + id).name || null;
const tookOff = (id, name) => { if (name || plate(id)) write(KEY_PLATE + id, name ? { name } : {}); };
module.exports = { load, allows, choose, rest, resting, plate, tookOff, events, HOUR, _use(o = {}) { if (o.db) dbOf = () => o.db; if (o.now) now = o.now; cache = null; listens = false; } };
