// A thread that runs one group of bots (hub.js says why and how). It is the program without a
// dashboard of its own: the same database, the same plugins except those that only work with the main
// storage, and the group's bots. What it logs, and what changes, goes to the main program.
require("../system/timer-clamp");
const { workerData, parentPort } = require("node:worker_threads");
const http = require("http"), path = require("path"), express = require("express");
const post = m => parentPort.postMessage(m);
const own = new Set(workerData.bots.map(Number)), hosted = new Set(workerData.storages.map(Number));
// Messages are only things that can be copied; anything else becomes its text.
const clean = v => { if (v == null || typeof v !== "object") return typeof v === "function" ? undefined : v; try { return JSON.parse(JSON.stringify(v, (k, x) => x instanceof Error ? { message: x.message, stack: x.stack } : typeof x === "bigint" ? Number(x) : x)); } catch { return String(v); } };

const { sendTo, log } = require("../utils/logger"), errorLog = require("../system/error-log");
let taskOf = () => null;
sendTo(({ level, message, details, meta }) => {
  const task = !meta?.plugin && /Task #(\d+) failed/.exec(message), info = task && taskOf(Number(task[1]));
  post({ t: "log", line: { level, message: String(message), details: clean(details), meta: clean({ ...(info ? { plugin: info.plugin, bot: info.botId } : {}), ...(meta || {}) }) } });
});
errorLog.sendTo(entry => post({ t: "error", entry }));
errorLog.hookConsole();

const place = require("./place"), bus = require("./bus");
place.use({ isHere: id => own.has(id), storageHere: id => hosted.has(id), send: (id, what, args) => post({ t: "do", id, what, args }), claim: id => { own.add(id); post({ t: "claim", id }); return true; } });
bus.start((kind, data, main) => post({ t: "bus", kind, data, main }), { inThread: true });
const settings = require("../config/settings"), db = require("../database/database");
db.share({ counter: workerData.counter, tell: key => bus.tell("setting", { key }) });
bus.on("setting", ({ key }) => db.otherWrite(key));
require("../bot/path-budget").shareWith(workerData.searching, workerData.seat);

const bots = require("../bot/bots"), connection = require("../bot/connection"), navigation = require("../bot/navigation"), cancellation = require("../tasks/cancellation");
const health = require("../system/health"), host = require("../plugins/host"), { createQueue } = require("../tasks/queue");
health.watchDatabase(db);
errorLog.configure({ bots: () => bots.list().map(b => ({ id: b.id, name: b.name, username: b.username })) });
const shared = globalThis.TorikBotShared = globalThis.TorikBotShared || {};
globalThis.TorikBotLib = require("../shared");
shared.speed = require("../bot/speed"); shared.flight = require("../bot/flight").api; shared.elytra = require("../bot/elytra").api;
shared.storage = Object.freeze({ version: 0 });   // the main storage isn't used from here (bots of the main base: remotes(), below)

// The main storage's queue stays with the main program; this one is never given anything.
const queue = createQueue({ db: db.openAnother(":memory:"), log, bots: () => ({ get: () => null, storageBotId: () => null, storageBotIds: () => [], storageHelperIds: () => [], isStorageBot: () => false, list: () => [] }) });
const registry = host.createRegistry(), router = host.Router();
const standalone = require("../standalone").start({ db, bots, goals: connection.goals, log, uses: name => name === "storage" || host.uses({ db, settings }, name) });
// Plugins that work with the main storage, or that look after all bots at once, run in the main program only.
const MAIN = new Set(["controller", "crafting", "smelting", "anvil", "kits", "brewing", "trading", "librarian", "farming", "ranch", "xpfarm", "tree-harvester", "stash-holder", "payout"]);
const skip = (dir, meta) => { const name = path.basename(dir); return name === "storage" || MAIN.has(name) || MAIN.has(meta.name) || !!meta.torikbot?.mainThreadOnly; };
const pluginCore = { connection, bots, navigation, cancellation, queue, db, log, settings, router, registry, storageOff: false, skip };
const storageDir = host.discover(settings).find(d => path.basename(d) === "storage" || host.readMeta(d).name === "torikbot-storage");
const storages = pluginCore.storages = require("../storages").createStorages({ core: pluginCore, host, dir: path.dirname(settings.dbPath), pluginDir: storageDir });
shared.storages = storages.api;
// For plugins that go through everything there is: what this thread doesn't look after.
shared.otherThreads = {
  // A bot of this base that runs in the main program: as a member of the storage it comes over (hub.js, sort).
  bring: (id, bid) => { const sid = storages.forBuild(Number(bid)); if (sid != null && hosted.has(sid) && !own.has(Number(id)) && storages.idOf(Number(id)) !== sid && !bots.isStorageBot(id)) storages.join(sid, [Number(id)]); },
  bot: id => !own.has(Number(id)), build: bid => { const id = storages.forBuild(Number(bid)); return id == null || !hosted.has(id); } };
require("../bot/chat-guard").setConsoleWords(() => ["scan", "sort", ...registry.commands.keys(), ...storages.commands()]);
const load = require("../system/load").start();   // this thread's share of the Performance page
const plugins = host.loadPlugins(pluginCore);
// Bots of the main base: the plugins that stay in the main program leave a part here that knows how to ask it (remote(ctx)).
function remotes() {
  for (const dir of host.discover(settings)) {
    const meta = host.readMeta(dir); if (!skip(dir, meta) || !host.uses({ db, settings }, path.basename(dir))) continue;
    try { const p = require(dir); p.remote?.(host.createContext(p.name, pluginCore)); } catch (e) { log("error", `${path.basename(dir)} can't be asked from the thread with the bots of ${workerData.name}: ${e.message}`, { stack: String(e.stack).split("\n").slice(0, 8).join("\n") }); }
  }
  // What any bot leaves in a chest is noticed in the main program too (shared/containers.js).
  const containers = require("../shared/containers"); containers.on("closed", e => { if (!e.far) bus.tell("chest-closed", clean(containers.forOthers(e)), { main: true }); });
}
storages.start();
if (workerData.work) remotes();
else try { require(storageDir).tend(host.createContext("storage", pluginCore)); } catch (e) { log("error", `The storages of ${workerData.name} can't be looked after: ${e.message}`, { stack: String(e.stack).split("\n").slice(0, 8).join("\n") }); }
// Plugins of the main program that have something to do for the crew of such a base as well (tend(ctx)): Farming for its fields.
if (!workerData.work) for (const dir of host.discover(settings)) {
  const meta = host.readMeta(dir), name = path.basename(dir); if (name === "storage" || dir === storageDir || !skip(dir, meta) || !host.uses({ db, settings }, name)) continue;
  try { const p = require(dir); p.tend?.(host.createContext(p.name, pluginCore)); } catch (e) { log("error", `${name} can't look after the bases of ${workerData.name}: ${e.message}`, { stack: String(e.stack).split("\n").slice(0, 8).join("\n") }); }
}
taskOf = id => { try { const st = storages.forTask(id), t = st.db.prepare("SELECT type,payload FROM tasks WHERE id=?").get(id), p = JSON.parse(t.payload || "{}"); return { plugin: st.registry.taskOwners[t.type] || "storage", botId: p.botId ?? p.bot_id ?? st.rec.botId }; } catch { return null; } };

// ---- What the main program shows and passes on
const ours = fn => (id, ...rest) => { if (own.has(Number(id)) && bots.get(id) && !bots.get(id).far) fn(id, ...rest); };
const tellState = ours((id, state) => post({ t: "state", id, state: clean(state) }));
bots.events.on("state", state => tellState(state.id, state));
bots.events.on("chat", ours((id, entry) => post({ t: "chat", id, entry })));
bots.events.on("chat-cleared", ours(id => post({ t: "chat-cleared", id })));
let telling = false; bots.events.on("roles-changed", () => { if (telling || hushed) return; telling = true; setTimeout(() => { telling = false; post({ t: "roles" }); }, 200); });
let hushed = false;
for (const e of ["task", "progress"]) storages.events.on(e, t => post({ t: "storage", event: e, data: clean(t) }));

// ---- Dashboard requests, handed over by the main program (web.js)
const app = express(), io = { emit: (event, ...args) => post({ t: "io", event, args: clean(args) }) };
app.use((req, res, next) => req.headers["x-torik-thread"] === workerData.token ? next() : res.status(403).end());
const addon = require("./addon-point")(); addon.thread?.({ bus, shared, db, own });
if (addon.accept) app.use((req, res, next) => { const n = req.headers["x-torik-note"]; if (n) addon.accept(req, JSON.parse(Buffer.from(n, "base64").toString("utf8"))); next(); });
app.use(express.json({ limit: "1mb" }));
app.use("/api", storages.middleware);
require("../storages/routes").register(app, { storages, bots, io, log });
require("../web/flight-routes").register(app, { bots, io, log });
const runCommand = require("../web/run-command")({ storages, registry, queue }), movement = () => require("../bot/movement-test");
const withBot = fn => async (req, res) => { const s = bots.get(req.params.id); if (!s) return res.status(404).json({ error: "No such bot" }); try { await fn(s, req, res); } catch (e) { res.status(e.status || 400).json({ error: e.message }); } };
app.get("/api/bots/:id/chat", withBot((s, req, res) => res.json(s.getChatHistory())));
app.post("/api/bots/:id/chat", withBot((s, req, res) => { const entry = s.sendChat(String(req.body?.message ?? "")); res.json({ ok: true, message: "Sent to the Minecraft server.", entry }); }));
app.delete("/api/bots/:id/chat", withBot((s, req, res) => { s.clearChatHistory(); res.json({ ok: true }); }));
app.post("/api/bots/:id/command", withBot((s, req, res) => runCommand(s, false, req, res)));
app.post("/api/bots/:id/movement-test", withBot(async (s, req, res) => {
  if (req.body?.direction === "stop") { movement().stop(); return res.json({ ok: true }); }
  if (s.getState().status !== "online" || s.getBot()?.pathfinder?.isMoving?.()) throw Object.assign(new Error("Wait for active movement/tasks and ensure bot is online"), { status: 409 });
  const result = await movement().run(s.getBot(), req.body?.direction); log("info", `[${s.account.name}] Manual movement test (client observations only)`, result); res.json(result);
}));
app.use("/api", router);
app.use((req, res) => res.status(404).json({ error: "Not found" }));
app.use((err, req, res, next) => { log("warn", `Dashboard request failed: ${err.message}`); if (!res.headersSent) res.status(err.status || 500).json({ error: err.message }); });
const server = http.createServer(app); load.watchServer(server);

// ---- Work that comes round
let leaving = false;
const every = (ms, fn) => setInterval(fn, ms).unref();
every(2000, () => { if (leaving) return; for (const { name, fn } of registry.ticks) try { fn(); } catch (e) { log("warn", `[${name}] Scheduled check failed`, { error: e.message }); } storages.tick(); });
every(1000, () => Atomics.store(workerData.beat, 0, Math.floor(Date.now() / 1000)));
every(30000, () => health.checkLoop((level, message, details) => log(level, `${workerData.name}: ${message}`, details)));
every(3600000, () => storages.prune(health.prune));   // old tasks and log lines of its storages
const inWater = id => { try { const e = bots.get(id)?.getBot()?.entity; return !!(e?.isInWater || e?.isInLava); } catch { return false; } };
const stats = () => { const m = process.memoryUsage(), names = new Set(); for (const id of own) for (const n of Object.keys(bots.get(id)?.getBot?.()?.players || {})) names.add(n); post({ t: "stats", stats: { loop: health.loop(), heapMb: Math.round(m.heapUsed / 1048576), players: [...names], swims: [...own].filter(inWater) } }); };
every(5000, stats);
require("../system/memory-watch").start();
// A task that doesn't stop after it was cancelled: its bot's connection ends first, then this thread starts over.
const reset = new Set();
every(1000, () => {
  const tasks = cancellation.list(); for (const id of [...reset]) if (!tasks.some(t => t.id === id)) reset.delete(id);
  for (const t of tasks) {
    if (!t?.requestedAt || leaving) continue; const age = Date.now() - t.requestedAt, s = t.botId != null ? bots.get(t.botId) : null;
    if (age >= 8000 && !reset.has(t.id)) { reset.add(t.id); if (s?.getBot()) s.resetSession(s.getBot(), "Cancellation watchdog: ending stuck session"); }
    if (age >= 20000) {
      log("error", `Task #${t.id} did not stop after cancellation; the thread with the bots of ${workerData.name} starts over with plugin journals intact`); const st = storages.forTask(t.id);
      if (st) { st.db.prepare("UPDATE tasks SET status='cancelled',error='Cancellation watchdog restarted service; inspect any transfer hold',completed_at=CURRENT_TIMESTAMP WHERE id=? AND status='running'").run(t.id); st.queue.pauseAutomation(); }
      setTimeout(() => process.exit(1), 200);
    }
  }
});
let crashes = [];
function survive(kind, err) {
  const message = err?.message || String(err), stack = String(err?.stack || message).split("\n").slice(0, 15).join("\n");
  log("error", `Caught an error that would have crashed TorikBot (${kind}): ${message}`, { stack });
  crashes = [...crashes.filter(t => Date.now() - t < 60000), Date.now()]; if (crashes.length > 20) setTimeout(() => process.exit(1), 200);
}
process.on("uncaughtException", e => survive("uncaughtException", e)); process.on("unhandledRejection", e => survive("unhandledRejection", e));

// ---- What the main program asks for
async function quiet(ms) {
  leaving = true; try { await storages.stop(ms); } catch {}
  try { await host.shutdownPlugins(plugins, registry); } catch {} try { standalone.stop(); } catch {}
  // Nothing steers the bots while they wait for their turn to leave: those in water swim up.
  const up = () => { for (const id of own) if (inWater(id)) try { bots.get(id).getBot().setControlState("jump", true); } catch {} }; up(); every(500, up); stats();
}
const DO = new Set(["start", "stop", "connect", "notice", "sendChat", "clearChatHistory"]);
parentPort.on("message", async m => {
  try {
    switch (m.t) {
      case "do": { const s = bots.get(m.id); if (s && !s.far && DO.has(m.what)) { if (m.what === "start" && leaving) return; s[m.what](...m.args); } return; }
      case "bus": hushed = true; try { bus.hear(m.kind, m.data); } finally { hushed = false; } return;
      case "take": own.add(m.id); place.rehost(m.id); return;
      case "drop": { const s = bots.get(m.id); if (s && !s.far) s.stop(); own.delete(m.id); place.rehost(m.id); return; }
      case "load": post({ t: "answer", n: m.n, value: clean(load.report(m.minutes)) }); return;
      case "quiet": await quiet(m.ms); post({ t: "answer", n: m.n, value: true }); return;
      case "end": storages.close(); try { db.close(); } catch {} server.close(); post({ t: "answer", n: m.n, value: true }); return;
    }
  } catch (e) { log("warn", `Bots of ${workerData.name}: ${e.message}`); if (m.n) post({ t: "answer", n: m.n, value: null }); }
});
server.listen({ path: workerData.pipe }, () => { post({ t: "ready", plugins: plugins.filter(p => p.loaded).map(p => p.name) }); stats(); });
