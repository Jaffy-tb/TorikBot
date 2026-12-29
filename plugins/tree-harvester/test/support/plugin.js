// Loads the plugin the way core does, with core's real shared helpers and a database in memory.
const path = require("node:path");
const Database = require("better-sqlite3");
const { goals } = require("mineflayer-pathfinder");
const lib = require(path.resolve(__dirname, "../../../../core/src/shared"));

function loadPlugin({ bots = [{ id: 1, name: "Tester" }], settings = {}, on = {}, places = {}, shared = {}, db = new Database(":memory:") } = {}) {
  for (const k of Object.keys(require.cache)) if (k.includes("/tree-harvester/src/") || k.endsWith("/tree-harvester/index.js")) delete require.cache[k];
  db.exec("CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT)");
  const put = (k, v) => db.prepare("INSERT OR REPLACE INTO settings VALUES(?,?)").run(`tree_harvester_${k}`, JSON.stringify(v));
  put("settings", { rtpCommand: "", ...settings }); put("bots", on); put("places", places);
  lib.speed.useDb(db); lib.speed.useMode("exact");
  globalThis.TorikBotShared = shared; globalThis.TorikBotLib = lib;
  const routes = {}, lines = [], logs = [], timers = [], roles = [], live = new Map(); let connect = null;
  const route = m => (p, fn) => { routes[`${m} ${p}`] = fn; };
  const list = bots.map(b => ({ storageBot: false, get state() { return { status: live.has(b.id) ? "online" : "offline" }; }, ...b }));
  const ctx = {
    db, lib, speed: lib.speed, log: (level, text) => logs.push({ level, text }), bot: { goals },
    bots: { list: () => list, storageBotId: () => list.find(b => b.storageBot)?.id ?? null, onConnect: fn => { connect = fn; }, notify: (id, text, kind) => lines.push({ id, text, kind }), addRole: fn => roles.push(fn), rolesChanged() {}, addStorageBotVeto: fn => { ctx.veto = fn; } },
    http: { get: route("GET"), put: route("PUT"), post: route("POST") }, schedule: { every: (ms, fn) => timers.push(fn) }
  };
  const plugin = require("../../index.js"); plugin.init(ctx);
  const p = {
    plugin, ctx, db, lines, logs, roles, shared: globalThis.TorikBotShared, tick: () => timers.forEach(t => t()),
    join(bot, id = 1) { live.set(id, bot); connect(bot, { id }); bot.once("end", () => live.delete(id)); },
    async call(method, url, body) {
      const parts = url.split("/");
      for (const [k, fn] of Object.entries(routes)) {
        const [m, pattern] = k.split(" "), want = pattern.split("/"), params = {};
        if (m !== method || want.length !== parts.length || !want.every((w, i) => w[0] === ":" ? (params[w.slice(1)] = parts[i], true) : w === parts[i])) continue;
        const out = { status: 200 };
        await fn({ body, params }, { status(s) { out.status = s; return this; }, json(b) { out.body = JSON.parse(JSON.stringify(b)); } });
        return out;
      }
      throw new Error(`no route ${method} ${url}`);
    },
    work: async (id = 1) => (await p.call("GET", "/tree-harvester")).body.bots.find(b => b.id === id).work,
    async close() { await plugin.shutdown(); db.close(); }
  };
  return p;
}
const until = async (test, ms, what = "condition") => { const end = Date.now() + ms; while (Date.now() < end) { const r = await test(); if (r) return r; await new Promise(r => setTimeout(r, 100)); } throw new Error(`timed out waiting for ${what}`); };
module.exports = { loadPlugin, until, lib };
