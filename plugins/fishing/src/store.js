// Settings and which bots fish in which mode (kept so fishing resumes after a restart).
const DEFAULTS = {
  warpCommand: "/warp afk",
  warpWaitSeconds: 5,
  searchRadius: 32,
  walkTimeoutSeconds: 60,
  checkSeconds: 60,
  recastIfNoBobber: false,
  biteTimeoutSeconds: 90,
  junkItems: []          // item IDs to throw back into the water
};
function create(db) {
  const get = key => { try { return JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(key)?.value || "null"); } catch { return null; } };
  const put = (key, v) => db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(key, JSON.stringify(v));
  const config = () => ({ ...DEFAULTS, ...(get("fishing_config") || {}) });
  function setConfig(input = {}) {
    const next = config();
    if (input.warpCommand !== undefined) {
      const v = String(input.warpCommand).trim();
      if (!v.startsWith("/") || v.length > 100) throw new Error("The warp command must start with /, like /warp afk.");
      next.warpCommand = v;
    }
    const num = (k, lo, hi) => { if (input[k] !== undefined) next[k] = Math.max(lo, Math.min(hi, Math.floor(Number(input[k]) || DEFAULTS[k]))); };
    num("warpWaitSeconds", 1, 60); num("searchRadius", 4, 64); num("walkTimeoutSeconds", 10, 300); num("checkSeconds", 15, 3600); num("biteTimeoutSeconds", 20, 600);
    if (input.junkItems !== undefined) {
      const { normalize } = require("./junk");
      next.junkItems = [...new Set([].concat(input.junkItems).map(s => String(s).trim()).filter(Boolean).map(normalize))].slice(0, 100);
    }
    if (input.recastIfNoBobber !== undefined) next.recastIfNoBobber = !!input.recastIfNoBobber;
    put("fishing_config", next);
    return next;
  }
  const modes = () => get("fishing_bots") || {};
  function setMode(id, mode) { const m = modes(); if (mode) m[id] = mode; else delete m[id]; put("fishing_bots", m); }
  return { config, setConfig, modes, setMode };
}
module.exports = { create, DEFAULTS };
