// Loads the plugin the way core does, with core's real shared helpers, a database in memory and real
// Mineflayer bots that log on to the test server when the plugin asks for it.
const path = require("node:path");
const Database = require("better-sqlite3"), mineflayer = require("mineflayer");
const { pathfinder, Movements, goals } = require("mineflayer-pathfinder");
const lib = require(path.resolve(__dirname, "../../../../core/src/shared"));

function loadPlugin(world, { bots = [{ id: 1, name: "Keeper", username: "Keeper" }], settings = { owners: ["Boss"] }, shared = {}, db = new Database(":memory:"), scale = 0.2 } = {}) {
  for (const k of Object.keys(require.cache)) if (k.includes("/stash-holder/src/") || k.endsWith("/stash-holder/index.js")) delete require.cache[k];
  db.exec("CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT)");
  db.prepare("INSERT OR REPLACE INTO settings VALUES('stash_holder',?)").run(JSON.stringify({ waitMinutes: 5, ...settings }));
  lib.speed.useDb(db); lib.speed.useMode("exact"); lib.speed.__testMode = true;
  globalThis.TorikBotShared = shared; globalThis.TorikBotLib = lib;
  const hooks = [], stayOuts = [], places = [], logs = [], routes = {}, on = new Map(), left = [];   // on: id -> mineflayer bot
  const row = id => bots.find(b => b.id === id), enabled = new Set();
  function join(id) {
    const b = row(id), bot = mineflayer.createBot({ host: "127.0.0.1", port: world.port, username: b.username, version: world.VERSION, hideErrors: false });
    on.set(id, bot); b.spawned = false; bot.loadPlugin(pathfinder); for (const f of hooks) f(bot, { id, name: b.name });
    bot.on("error", () => {});
    bot.on("spawn", () => { const m = new Movements(bot); Object.assign(m, { canDig: false, allow1by1towers: false, scafoldingBlocks: [], allowParkour: false, maxDropDown: 1 }); bot.pathfinder.setMovements(m); b.spawned = true; });
    bot.once("end", () => { if (on.get(id) === bot) on.delete(id); if (enabled.has(id)) setTimeout(() => { if (enabled.has(id) && !on.has(id)) join(id); }, 500); });
  }
  const visit = id => { if (enabled.has(id)) return; enabled.add(id); join(id); }, leave = id => { left.push(id); enabled.delete(id); on.get(id)?.quit(); on.delete(id); };
  const ctx = {
    db, lib, speed: lib.speed, stashScale: scale, sweepGap: 50, log: (level, text) => logs.push(`${level} ${text}`), bot: { goals },
    bots: { list: () => bots.map(b => ({ ...b, state: { enabled: enabled.has(b.id), status: on.get(b.id)?.entity && b.spawned ? "online" : "offline", ...b.state } })), onConnect: f => hooks.push(f), visit, leave, stayOut: f => stayOuts.push(f), secretPlaces: f => places.push(f), addRole() {}, rolesChanged() {}, isStorageBot: id => !!row(id).storageBot, notify() {} },
    http: Object.fromEntries(["get", "put", "post", "delete"].map(m => [m, (p, fn) => { routes[`${m.toUpperCase()} ${p}`] = fn; }]))
  };
  const plugin = require("../../index.js"); plugin.init(ctx);
  const p = {
    ctx, db, logs, on, left, stayOuts, places, visit, leave, shared: globalThis.TorikBotShared,
    async call(method, url, body) {
      const [pathname, qs] = url.split("?"), parts = pathname.split("/");
      for (const [k, fn] of Object.entries(routes)) {
        const [m, pattern] = k.split(" "), want = pattern.split("/"), params = {};
        if (m !== method || want.length !== parts.length || !want.every((x, i) => x[0] === ":" ? (params[x.slice(1)] = parts[i], true) : x === parts[i])) continue;
        const out = { status: 200 }; await fn({ body, params, query: Object.fromEntries(new URLSearchParams(qs || "")) }, { status(s) { out.status = s; return this; }, json(b) { out.body = JSON.parse(JSON.stringify(b)); } });
        if (out.status !== 200) throw Object.assign(new Error(out.body.error), { status: out.status }); return out.body;
      }
      throw new Error(`no route ${method} ${url}`);
    },
    stash: async (id = 1) => (await p.call("GET", "/stash-holder")).stashes.find(s => s.id === id),
    idle: (id = 1, ms = 90000) => until(async () => { const s = await p.stash(id); return s && !s.trip && s; }, ms, "the trip to end"),
    phase: (name, id = 1, ms = 30000) => until(async () => { const s = await p.stash(id); return s?.trip?.phase === name && s; }, ms, `phase ${name}`),
    items: async (q = "") => (await p.call("GET", `/stash-holder/items?q=${encodeURIComponent(q)}`)).items,
    async stop() { await plugin.shutdown(); for (const id of [...enabled]) leave(id); },
    async close() { await plugin.shutdown(); for (const id of [...enabled]) leave(id); world.close(); }
  };
  return p;
}
const until = async (test, ms, what = "condition") => { const end = Date.now() + ms; while (Date.now() < end) { const r = await test(); if (r) return r; await new Promise(r => setTimeout(r, 50)); } throw new Error(`timed out waiting for ${what}`); };
module.exports = { loadPlugin, until, lib };
