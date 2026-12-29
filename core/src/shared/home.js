"use strict";
// Where a bot belongs, for walking decisions (shared/open.js, bot/unstick.js).
// A plugin may set bot.torikHome = () => ({ x, y, z, dimension? }) for a job's own home. With a dimension it
// only counts in that world: elsewhere the bot is on an errand at the chests. Else Drop inventory's
// home spot, else the first Drop-Off chest. The saved ones are read at most every 30 s.
let cache = { at: 0, v: null };
const spot = h => h && [h.x, h.y, h.z].every(v => typeof v === "number" && Number.isFinite(v)) ? { x: h.x, y: h.y, z: h.z } : null;
function dropConfig() {
  try { const db = require("../database/database"); return JSON.parse(db.prepare("SELECT value FROM settings WHERE key='inventory_drop_config'").get()?.value || "{}") || {}; } catch { return {}; }
}
function saved() {
  if (Date.now() - cache.at < 30000) return cache.v;
  let v = spot(dropConfig().homeSpot);
  if (!v) { try { const db = require("../database/database"); v = spot(db.prepare("SELECT x,y,z FROM chests WHERE role='dropoff' AND enabled=1 ORDER BY id LIMIT 1").get()); } catch { v = null; } }
  cache = { at: Date.now(), v };
  return v;
}
function ownHome(bot) { try { const h = typeof bot?.torikHome === "function" ? bot.torikHome() : null; return spot(h) && { ...spot(h), dimension: h.dimension || null }; } catch { return null; } }
function homeOf(bot) {
  const own = ownHome(bot); if (own && (!own.dimension || own.dimension === String(bot.game?.dimension || "").replace("minecraft:", ""))) return spot(own);
  const base = baseOf(bot);
  return base === undefined ? saved() : base;
}
// A bot of another storage (storages/index.js) lives at that storage's base: undefined for every other bot.
function baseOf(bot) {
  try { const s = globalThis.TorikBotShared?.storages, id = s?.idOfBot(bot); return id != null && s.idOf(id) != null ? s.homeOf(id) : undefined; } catch { return undefined; }
}
const homeCommand = () => { const c = dropConfig().homeCommand; return typeof c === "string" && c.trim().startsWith("/") ? c.trim() : "/home"; };
module.exports = { homeOf, ownHome, homeCommand, _reset: () => { cache = { at: 0, v: null }; } };
