// Loads the plugin the way core does, with core's real shared helpers and a database in memory.
const path = require("node:path");
const Database = require("better-sqlite3");
const { goals, Movements } = require("mineflayer-pathfinder");
const lib = require(path.resolve(__dirname, "../../../../core/src/shared"));
function loadPlugin({ bots = [{ id: 1, name: "Tester" }], settings = {}, shared = {}, db = new Database(":memory:"), waits = {} } = {}) {
  for (const k of Object.keys(require.cache)) if (k.includes("/librarian-reroll/src/") || k.endsWith("/librarian-reroll/index.js")) delete require.cache[k];
  db.exec("CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT)");
  lib.speed.useDb(db); lib.speed.useMode("exact"); globalThis.TorikBotShared = shared; globalThis.TorikBotLib = lib;
  const routes = {}, lines = [], logs = [], timers = [], live = new Map(); let connect = null;
  const route = m => (p, fn) => { routes[`${m} ${p}`] = fn; }, list = bots.map(b => ({ storageBot: false, get state() { return { status: live.has(b.id) ? "online" : "offline" }; }, ...b }));
  const t0 = Date.now(), live2 = (...a) => { if (process.env.LIVE) console.error(((Date.now() - t0) / 1000).toFixed(1), ...a); };
  const ctx = { db, lib, speed: lib.speed, log: (level, text) => { live2(level, text); logs.push({ level, text }); }, bot: { goals },
    bots: { list: () => list, storageBotId: () => list.find(b => b.storageBot)?.id ?? null, onConnect: fn => { connect = fn; }, notify: (id, text, kind) => { live2(id, text); lines.push({ id, text, kind }); }, addRole() {}, rolesChanged() {}, addStorageBotVeto() {} },
    http: { get: route("GET"), put: route("PUT"), post: route("POST") }, schedule: { every: (ms, fn) => timers.push(fn) } };
  const plugin = require("../../index.js"); plugin._waits = { idle: 300, settle: 100, level: 100, drop: 300, ...waits }; plugin.init(ctx);
  const timer = setInterval(() => timers.forEach(t => t()), 1000);
  const p = { plugin, ctx, db, lines, logs, shared: globalThis.TorikBotShared,
    join(bot, id = 1) { const m = new Movements(bot); m.canDig = false; m.allow1by1towers = false; m.scafoldingBlocks = []; m.maxDropDown = 1; m.allowParkour = false; bot.pathfinder.setMovements(m); live.set(id, bot); connect(bot, { id, name: list.find(b => b.id === id).name }); bot.once("end", () => live.delete(id)); },
    async call(method, url, body) {
      for (const [k, fn] of Object.entries(routes)) {
        const [m, pattern] = k.split(" "); if (m !== method) continue; const names = [], hit = url.match(new RegExp("^" + pattern.replace(/:(\w+)/g, (_, n) => { names.push(n); return "([^/]+)"; }) + "$")); if (!hit) continue;
        const out = { status: 200 }; await fn({ body, params: Object.fromEntries(names.map((n, i) => [n, hit[i + 1]])) }, { status(s) { out.status = s; return this; }, json(b) { out.body = JSON.parse(JSON.stringify(b)); } }); return out;
      }
      throw new Error(`no route ${method} ${url}`);
    },
    view: async () => (await p.call("GET", "/librarian-reroll")).body,
    async close() { clearInterval(timer); await plugin.shutdown(); } };
  p.settings = p.call("PUT", "/librarian-reroll/settings", settings); return p;
}
const until = async (test, ms, what = "condition") => { const end = Date.now() + ms; while (Date.now() < end) { const v = await test(); if (v) return v; await new Promise(r => setTimeout(r, 100)); } throw new Error(`timed out waiting for ${what}`); };
module.exports = { loadPlugin, until };
