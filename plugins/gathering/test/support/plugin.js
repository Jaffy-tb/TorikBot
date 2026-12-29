// Loads the plugin the way core does, with core's real shared helpers and a database in memory.
const path = require("node:path");
const Database = require("better-sqlite3");
const { goals } = require("mineflayer-pathfinder");
const CORE = process.env.TORIKBOT_CORE || path.resolve(__dirname, "../../../../core");
const lib = require(path.join(CORE, "src/shared"));
lib.speed.useMode("exact");

function loadPlugin({ bots = [{ id: 1, name: "Tester" }], jobs = {}, running = {}, shared = {}, chests = null, oldSettings = false } = {}) {
  for (const k of Object.keys(require.cache)) if (k.includes("/gathering/src/") || k.endsWith("/gathering/index.js")) delete require.cache[k];
  const db = new Database(":memory:");
  db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)");
  const put = (k, v) => db.prepare("INSERT OR REPLACE INTO settings VALUES(?,?)").run(k, JSON.stringify(v));
  put("gathering_jobs", jobs); put("gathering_running", running); if (!oldSettings) put("gathering_full_bags", { done: true });
  if (chests) { db.exec("CREATE TABLE chests(x,y,z,role,enabled)"); for (const c of chests) db.prepare("INSERT INTO chests VALUES(?,?,?,?,1)").run(c.x, c.y, c.z, c.role); }
  lib.speed.useDb(db);
  globalThis.TorikBotShared = shared; globalThis.TorikBotLib = lib;
  const routes = {}, lines = [], logs = [], timers = [], roles = [], resets = []; let connect = null;
  const route = m => (p, fn) => { routes[`${m} ${p}`] = fn; };
  const live = new Map(), list = bots.map(b => ({ storageBot: false, get state() { return { status: live.has(b.id) ? "online" : "offline" }; }, ...b }));
  const ctx = {
    db, lib, speed: lib.speed, log: (level, text, details) => logs.push({ level, text, details }),
    bot: { goals, resetSession: (bot, why) => { resets.push(why); return true; } },
    bots: { list: () => list, storageBotId: () => list.find(b => b.storageBot)?.id ?? null, onConnect: fn => { connect = fn; }, notify: (id, text, kind) => lines.push({ id, text, kind }), addRole: fn => roles.push(fn), rolesChanged() {}, addStorageBotVeto: fn => { ctx.veto = fn; } },
    http: { get: route("GET"), put: route("PUT"), post: route("POST") }, ui: { addPage() {} },
    schedule: { every: (ms, fn) => timers.push(fn) }
  };
  const plugin = require("../../index.js"); plugin.init(ctx);
  return {
    plugin, ctx, db, lines, logs, roles, resets, put, shared: globalThis.TorikBotShared, tick: () => timers.forEach(t => t()),
    stored: k => JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(k)?.value || "null"),
    join(bot, id = 1) { live.set(id, bot); connect(bot, { id, name: "Tester" }); bot.once?.("end", () => live.delete(id)); },
    async call(method, url, body) {
      for (const [k, fn] of Object.entries(routes)) {
        const [m, pattern] = k.split(" "); if (m !== method) continue;
        const names = [], re = new RegExp("^" + pattern.replace(/:(\w+)/g, (_, n) => { names.push(n); return "([^/]+)"; }) + "$"), hit = url.match(re); if (!hit) continue;
        const out = { status: 200 };
        await fn({ body, params: Object.fromEntries(names.map((n, i) => [n, hit[i + 1]])) }, { status(s) { out.status = s; return this; }, json(b) { out.body = JSON.parse(JSON.stringify(b)); } });
        return out;
      }
      throw new Error(`no route ${method} ${url}`);
    },
    job: async function () { return (await this.call("GET", "/gathering")).body.bots[0].job; },
    async close() { await plugin.shutdown(); db.close(); }
  };
}
const until = async (test, ms, what = "condition") => { const end = Date.now() + ms; while (Date.now() < end) { const v = await test(); if (v) return v; await new Promise(r => setTimeout(r, 100)); } throw new Error(`timed out waiting for ${what}`); };
module.exports = { loadPlugin, until, lib };
