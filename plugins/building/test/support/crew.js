// The whole plugin with real bots in the test world: accounts that are made and join, commands of the
// server (/home, /sethome, /tpa, /rtp, /spawn), and more than one world.
const Database = require("better-sqlite3"), { Vec3 } = require("vec3"), { lib } = require("./build");
const { createWorld } = require("./world"), plugin = require("../../index");
const wait = ms => new Promise(r => setTimeout(r, ms));
// o: { size, spawn: where new bots come in, places: { home of a bot }, no: commands the server lacks, limit: accounts it takes, chest, stockOf, others }
async function setup({ size = 6, build = () => {}, spawn = new Vec3(60.5, 65, 60.5), no = [], limit = Infinity, chest = null, stockOf = () => 100000, others = {}, rtp = { at: new Vec3(-70.5, 65, 60.5), world: "overworld" } } = {}) {
  const w = await createWorld({ ground: 64, size, build }), db = new Database(":memory:"), list = [], live = new Map(), routes = {}, timers = [], connect = [], said = [], homes = {}, deaf = {} /* bot -> how many of its next /home do nothing */, notes = [], logs = [];
  db.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT); CREATE TABLE chests (id INTEGER PRIMARY KEY, x,y,z, role TEXT, enabled INTEGER DEFAULT 1)"); if (chest) db.prepare("INSERT INTO chests(x,y,z,role) VALUES(?,?,?,'storage')").run(chest.x, chest.y, chest.z);
  const hooks = {}; db.onOtherWrite = (k, fn) => { (hooks[k] ||= []).push(fn); };   // what was changed in the database from outside: rewrote(key)
  const asked = new Map(), P = n => w.players.get(n), go = (n, to) => setTimeout(() => P(n) && w.warp(n, to.at, to.world), 250), here = n => ({ at: P(n).pos.clone(), world: P(n).world });
  w.onChat((name, m) => {
    said.push(`${name} ${m}`); const cmd = m.split(" ")[0], arg = m.slice(cmd.length + 1);
    if (no.includes(cmd)) return w.tell(name, "Unknown or incomplete command, see below for error");
    if (cmd === "/home" && deaf[name] > 0) { deaf[name]--; w.tell(name, "Teleport cancelled, you moved at 12 -40"); } else if (cmd === "/home") homes[name] ? go(name, homes[name]) : w.tell(name, "You have no home"); else if (cmd === "/sethome") { homes[name] = here(name); w.tell(name, "Home set."); }
    else if (cmd === "/rtp") go(name, w.players.get(name)?.pos.distanceTo(rtp.at) < 32 ? { ...rtp, at: rtp.at.offset(0, 0, -70) } : rtp); else if (cmd === "/spawn") go(name, { at: spawn, world: "overworld" });
    else if (cmd === "/tpa") asked.set(arg, name); else if (cmd === "/tpaccept") { const from = asked.get(name); asked.delete(name); if (from && (!arg || arg === from)) go(from, here(name)); }
  });
  let made = 0;
  async function enter(id, at, world) {
    const b = list.find(x => x.id === id); if (live.has(id)) return; b.state.status = "connecting";
    if (made > limit && b.fresh) { b.state.refused = "Too many accounts registered from this IP address."; b.state.status = "offline"; b.state.enabled = false; return; }
    const bot = await w.join(b.username, at || spawn); live.set(id, bot); if (world) { w.warp(b.username, at, world); await wait(600); } b.state.status = "online"; b.state.enabled = true; for (const f of connect) f(bot, b);
  }
  const add = (fresh = false) => { const id = list.length + 1, b = { id, name: `bot${id}`, username: `bot${id}`, fresh, state: { status: "offline", enabled: false } }; list.push(b); return b; };
  const put = k => (p, fn) => { routes[`${k} ${p}`] = fn; }, shared = globalThis.TorikBotShared = { storage: chest ? { stock: n => stockOf(n), sources: () => [{ count: 1000, chest: { id: 1, ...chest } }], refresh: async () => {} } : undefined, jobs: {}, ...others };
  const real = lib.trade.chests.takeFromNetwork; lib.trade.chests.takeFromNetwork = async (bot, q) => { if (bot.torikAlone?.()) throw new Error("a bot on its own went to storage"); const p = bot.entity.position; if (Math.hypot(p.x - chest.x, p.z - chest.z) > 30 || bot.game.dimension !== "overworld") throw new Error("not at the chests"); const got = w.give(bot.username, q.item, q.need); await wait(50); return { got, problems: [] }; };
  const ctx = { db, lib, log: (l, t) => { logs.push(`${l} ${t}`); if (process.env.VERBOSE) console.log(l, t); }, http: { get: put("get"), post: put("post"), put: put("put"), delete: put("delete") }, bot: { goals: w.goals }, schedule: { every: (ms, fn) => timers.push(setInterval(fn, Math.min(ms, 1000))) },
    bots: { list: () => list, notify: (id, t) => notes.push(`${id} ${t}`), onConnect: fn => connect.push(fn), storageBotId: () => null, canMakeAccounts: () => true, newAccount: () => { made++; const b = add(true); return { id: b.id, name: b.name, username: b.username }; }, join: id => { enter(id).catch(e => logs.push(`error ${e.message}`)); } } };
  plugin.init(ctx);
  const call = async (k, p, params = {}, body = {}) => { let code = 200, out; await routes[`${k} ${p}`]({ params, body, query: {} }, { status(c) { code = c; return this; }, json(v) { out = v; } }); return { code, out }; };
  const until = async (test, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await test()) return true; await wait(250); } return false; };
  if (process.env.VERBOSE) timers.push(setInterval(async () => { for (const b of (await view()).bots) if (b.work) console.log(`   ${b.name} ${b.work.status}: ${b.work.detail} | placed ${b.work.placed}, trips ${b.work.trips}, slots ${live.get(b.id)?.inventory.emptySlotCount()}, ${live.get(b.id)?.inventory.emptySlotCount() < 5 ? JSON.stringify(live.get(b.id).inventory.items().reduce((m, i) => (m[i.name] = (m[i.name] || 0) + i.count, m), {})) : ""} ${live.get(b.id)?.game.dimension}, at ${live.get(b.id)?.entity?.position.floored()}`); if (routes["get /gathering"]) { const g = (await call("get", "/gathering")).out; for (const x of g.bots || g.list || []) if (x.state || x.job || x.status) console.log("      gathering", x.name, JSON.stringify(x.state || x.job || x.status).slice(0, 260)); for (const n of notes.splice(0)) console.log("      note", n); } }, 5000));
  const view = async () => (await call("get", "/building")).out;
  return { rewrote: k => { for (const f of hooks[k] || []) f(); }, ctx, w, db, list, live, said, homes, deaf, notes, logs, shared, call, until, view, add, enter, wait, async close() { plugin.shutdown(); for (const t of timers) clearInterval(t); lib.trade.chests.takeFromNetwork = real; w.close(); await wait(200); } };
}
module.exports = { setup };
