const express = require("express");
const http = require("http");
const path = require("path");
const { Server } = require("socket.io");
const settings = require("./config/settings");
const db = require("./database/database");
const bot = require("./bot/connection");
const bots = require("./bot/bots");
const vpn = require("./bot/vpn");
const proxies = require("./bot/proxies");
const navigation = require("./bot/navigation");
const cancellation = require("./tasks/cancellation");
const queue = require("./tasks/queue");
const botCommands = require("./bot/commands");
const { log, events: logEvents } = require("./utils/logger");
const pluginHost = require("./plugins/host");
const errorLog = require("./system/error-log");
errorLog.hookConsole();
// rc.64: event-loop delay, slow database queries, task/log housekeeping (system/health.js).
const health = require("./system/health");
health.start({ db, dbPath: settings.dbPath, log, others: fn => storages.prune(fn) });
errorLog.configure({ bots: () => bots.list().map(b => ({ id: b.id, name: b.name, username: b.username })) });
logEvents.on("log", e => { if (e.level === "error" || e.level === "warn") errorLog.add({ level: e.level, message: e.message, details: e.details, plugin: e.meta?.plugin, bot: e.meta?.bot }); });

const app = express();
const server = http.createServer(app);
const localOnly = settings.localOnly ? require("./web/local-only") : null;
// Other websites open in the same browser can't use the dashboard, with or without a password.
const guard = localOnly || require("./web/own-pages");
const io = new Server(server, { allowRequest: guard.allowRequest });
app.use(guard.middleware);
app.use(express.json({ limit: "1mb" }));
// Dashboard password (web/auth.js). Checked before any page, file or API call.
const auth = require("./web/auth").create({ password: settings.dashboardPassword, db, log, allowFirst: settings.localOnly });
app.use(auth.middleware);
// A changed password drops every live socket too; pages reconnect after signing in.
auth.routes(app, path.join(__dirname, "../public/login.html"), { onChanged: () => io.disconnectSockets(true) });
require("./system/env-import").run({ log });
io.use(auth.socketGuard);
// rc.110: plugins come from a library and work without each other (plugins/library.js, standalone/).
// rc.108: API calls skip the dashboard's files (web/public-files.js).
app.use(require("./web/public-files").skipApi(express.static(path.join(__dirname, "../public"), { index: "index.html" })));

// ---- Plugins ---------------------------------------------------------------
// Shared helpers and the bot speed service, set before any plugin file loads.
const speed = require("./bot/speed");
globalThis.TorikBotLib = require("./shared");
(globalThis.TorikBotShared = globalThis.TorikBotShared || {}).speed = speed;
globalThis.TorikBotShared.flight = require("./bot/flight").api;
const registry = pluginHost.createRegistry();
// rc.98: plain chat that starts like a plugin console command is refused (bot/chat-guard.js).
require("./bot/chat-guard").setConsoleWords(() => registry.commands.keys());
const pluginRouter = pluginHost.Router();
// The storage bot can't change while tasks are queued or running: they belong to it.
bots.addStorageBotVeto(() => queue.anyBusy() || queue.active().length ? "Wait for queued tasks to finish (or cancel them) before changing the storage bot." : null);
const PLUGINS_DIR = path.resolve(__dirname, "../../plugins");
const library = require("./plugins/library").create({ db, dir: settings.pluginLibrary, pluginsDir: PLUGINS_DIR, log,
  choiceFile: path.join(process.env.TORIKBOT_DATA_DIR || path.resolve(__dirname, "../../data"), "plugins-choice.txt") });
require("./plugins/install").installWaiting(PLUGINS_DIR, { requireFrom: __dirname, log });
library.sync();
const store = require("./plugins/store").create({ ...settings.pluginStore, db });
// Small versions of what plugins ask each other for, when the plugin that gives it isn't used.
const uses = name => pluginHost.uses({ db, settings }, name);
const standalone = require("./standalone").start({ db, bots, goals: bot.goals, log, uses });
// Other storages next to the main one, for bases that stay apart (storages/index.js).
const pluginCore = { connection: bot, bots, navigation, cancellation, queue, db, log, settings, router: pluginRouter, registry, storageOff: standalone.on.chests };
const storages = pluginCore.storages = require("./storages").createStorages({ core: pluginCore, host: pluginHost,
  dir: path.dirname(settings.dbPath), pluginDir: standalone.on.chests ? null : pluginHost.discover(settings).find(d => pluginHost.readMeta(d).name === "storage" || path.basename(d) === "storage") || null });
globalThis.TorikBotShared.storages = storages.api;
const plugins = pluginHost.loadPlugins(pluginCore);
storages.start();
app.use("/api", storages.middleware);   // a page that shows another storage says so with a header
require("./storages/routes").register(app, { storages, bots, io, log });
require("./standalone").routes(app, { ...standalone, bots, goals: bot.goals, log });
// ---- Errors page: recent errors/warnings tagged by bot and plugin ---------
errorLog.configure({
  plugins: plugins.map(p => p.name),
  storageBotId: () => bots.storageBotId(),
  taskInfo: id => { try { const t = (storages.forTask(id)?.db || db).prepare("SELECT type,payload FROM tasks WHERE id=?").get(id); if (!t) return null; let p = {}; try { p = JSON.parse(t.payload || "{}"); } catch {} return { type: t.type, plugin: registry.taskOwners[t.type] || null, botId: p.botId ?? p.bot_id ?? null }; } catch { return null; } }
});
const lastStateError = new Map();
bots.events.on("state", st => {
  const err = st?.error && !st.authCode ? String(st.error) : null;
  if (err === (lastStateError.get(st?.id) || null)) return;
  lastStateError.set(st?.id, err);
  if (err && !errorLog.recentlySaid(st.id, err)) errorLog.add({ level: "warn", message: err, bot: st.id, source: "bot" });
});
app.get("/api/errors", (req, res) => res.json({
  entries: errorLog.list(req.query),
  bots: bots.list().map(b => ({ id: b.id, name: b.name })),
  plugins: plugins.filter(p => p.loaded).map(p => p.name)
}));
app.delete("/api/errors", (req, res) => res.json({ removed: errorLog.clear({ bot: req.query.bot, plugin: req.query.plugin }) }));

// Plugin status fields (storage totals, crafting, ...). Some read the whole storage index, and
// the storage bot's state arrives every second and on every health change, so the result is
// reused for 3 seconds (rc.64).
let pluginStatusCache = null, pluginStatusAt = 0;
function pluginStatus() {
  if (pluginStatusCache && Date.now() - pluginStatusAt < 3000) return pluginStatusCache;
  const extra = {};
  for (const fn of registry.status) { try { Object.assign(extra, fn()); } catch (e) { log("warn", "Plugin status failed", { error: e.message }); } }
  pluginStatusCache = extra; pluginStatusAt = Date.now();
  return extra;
}

// ---- Bot speed (Settings → General) ---------------------------------------------
const speedPayload = () => ({ mode: speed.mode(), bots: bots.list().map(b => ({ name: b.name, online: b.state?.status === "online", ...speed.status(b.id) })) });
app.get("/api/settings/speed", (req, res) => res.json(speedPayload()));
app.put("/api/settings/speed", (req, res) => {
  try { const m = speed.setMode(String(req.body?.mode || "")); log("info", `Bot speed: ${m === "fast" ? "Fast (adjusts itself)" : "Vanilla (normal-player timings)"}`); res.json(speedPayload()); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
app.post("/api/settings/speed/reset", (req, res) => { speed.resetAll(); log("info", "Bot speed: learned pace cleared for every bot"); res.json(speedPayload()); });
{ let t = null; speed.events.on("change", () => { if (t) return; t = setTimeout(() => { t = null; io.emit("speed", speedPayload()); }, 1000); t.unref?.(); }); }

// ---- Flying (Settings → General) ----
require("./web/flight-routes").register(app, { bots, io, log });

// ---- Core routes -----------------------------------------------------------
app.post('/api/tasks/cancel-all',(req,res)=>res.json(queue.cancelAll()));
app.get("/api/status", (req,res) => res.json({ ...pluginStatus(), bot: bot.getState(), queueBlocker:queue.busy()?null:queue.blocker(), automationPaused:queue.automationPaused(), dropoffsPaused:queue.automationPaused() }));
app.get("/api/bot/status", (req,res) => res.json(bot.getState()));
app.post("/api/bot/start", (req,res) => res.json(bot.start()));
app.post("/api/bot/stop", (req,res) => {queue.cancelAll();require("./bot/movement-test").stop();res.json(bot.stop());});
app.post('/api/bot/movement-test', async (req,res)=>{
  const movement=require('./bot/movement-test');
  try{
    if(req.body?.direction==='stop'){movement.stop();return res.json({ok:true});}
    if(queue.busy() || bot.getState().status!=='online' || bot.getBot()?.pathfinder?.isMoving?.()) throw Error('Wait for active movement/tasks and ensure bot is online');
    const result=await movement.run(bot.getBot(),req.body?.direction);
    log('info','Manual movement test (client observations only)',result);res.json(result);
  }catch(err){res.status(409).json({error:err.message});}
});
app.post("/api/bot/chat", (req, res) => {
  try {
    const message = String(req.body?.message ?? "");
    const entry = bot.sendChat(message);
    res.json({ ok: true, message: "Sent to the Minecraft server.", entry });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});
app.get("/api/bot/chat", (req, res) => res.json(bot.getChatHistory()));
app.delete("/api/bot/chat", (req, res) => { bot.clearChatHistory(); res.json({ ok: true }); });
// Dashboard console input for one bot. Plugin commands (scan, sort) and the
// task-queue movement guard only apply to the storage bot.
async function runCommand(session, isStorageBot, req, res) {
  try {
    const command = String(req.body?.command || "").trim();
    if (!command) return res.status(400).json({ ok: false, error: "Enter an application control command." });
    // Slash-prefixed input is always forwarded to Minecraft, never interpreted locally.
    if (command.startsWith("/")) {
      const entry = session.sendChat(command);
      return res.json({ ok: true, message: "Minecraft command sent to the server.", entry });
    }
    const normalized = command.toLowerCase();
    // Commands added by plugins (e.g. storage's "scan" and "sort").
    const other = storages.workerFor(session.id);   // the storage bot of another storage: scan and sort mean that one
    const pluginCommand = (other?.registry || registry).commands.get(normalized);
    if (pluginCommand) {
      if (!isStorageBot && !other) return res.status(409).json({ ok: false, error: `"${normalized}" runs on the storage bot. Switch to it, or make this bot the storage bot on the Bots page.` });
      try { return res.json({ ok: true, ...(await pluginCommand(command)) }); }
      catch (err) { return res.status(err.status || 400).json({ ok: false, error: err.message }); }
    }
    const appControls = /^(help|status|stop|halt|come|say|goto)(\s|$)/i;
    if (!appControls.test(command)) {
      const entry = session.sendChat(command);
      return res.json({ ok: true, message: "Chat message sent to the Minecraft server.", entry });
    }
    if ((isStorageBot || other) && ((other?.queue || queue).busy() || require("./bot/movement-test").busy()) && /^(goto|come|stop|halt)(\s|$)/i.test(command)) throw new Error("Wait for the active task before issuing movement commands.");
    const result = await botCommands.execute(command, session);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
}
app.post("/api/bot/command", (req,res) => runCommand(bot, true, req, res));

// ---- Bots and VPNs ---------------------------------------------------------
const botsPayload = () => ({ bots: bots.list(), storages: storages.list(), storageBotId: bots.storageBotId(), vpns: vpn.list().map(v => v.name), ...(proxies.enabled() ? { proxies: proxies.choices() } : {}) });
// A login password that other bots have too, and a free proxy: the page asks first (then sends sharedOk).
const askFirst = (req, res, id) => { const question = proxies.enabled() && !req.body?.sharedOk && bots.freeProxyQuestion(req.body || {}, id); if (question) res.status(409).json({ error: question, sharedPassword: true }); return !!question; };
function withBot(handler) {
  return async (req, res) => {
    const session = bots.get(req.params.id);
    if (!session) return res.status(404).json({ error: "No such bot" });
    try { await handler(session, session.id === bots.storageBotId(), req, res); }
    catch (err) { res.status(err.status || 400).json({ error: err.message }); }
  };
}
app.get("/api/bots", (req,res) => res.json(botsPayload()));
app.post("/api/bots", (req,res) => { try { if (askFirst(req, res)) return; const s = bots.add(req.body || {}); if (req.body?.start) s.start(); io.emit("bots-changed"); res.json(botsPayload()); } catch (e) { res.status(400).json({ error: e.message }); } });
app.patch("/api/bots/:id", withBot((s, isStorage, req, res) => { if (askFirst(req, res, s.id)) return; bots.update(s.id, req.body || {}); io.emit("bots-changed"); res.json(botsPayload()); }));
// rc.65: a storage helper shares the storage work in its own queue lane.
app.post("/api/bots/:id/storage-helper", withBot((s, isStorage, req, res) => { bots.setStorageHelper(s.id, !!req.body?.on); io.emit("bots-changed"); res.json(botsPayload()); }));
app.delete("/api/bots/:id", withBot((s, isStorage, req, res) => { if (!isStorage && queue.busy(s.id)) throw new Error("Wait for this bot's storage task to finish (or cancel it) before removing it."); if (isStorage) { const veto = queue.busy() || queue.active().length; if (veto) throw new Error("Wait for queued tasks to finish (or cancel them) before removing the storage bot."); } bots.remove(s.id); io.emit("bots-changed"); res.json(botsPayload()); }));
// Generate new cracked account (Manage bots). Passwords are never sent back.
app.get("/api/new-account", (req,res) => res.json({ ...bots.newAccountDefaults(), suggestedName: bots.freshUsername() }));
app.put("/api/new-account", (req,res) => { try { res.json(bots.setNewAccountDefaults(req.body || {})); } catch (e) { res.status(400).json({ error: e.message }); } });
app.post("/api/new-account", (req,res) => { try { const b = req.body || {}; const s = bots.generateAccount({ username: b.username, password: b.password, vpn: b.vpn === undefined ? undefined : (b.vpn || null), ownPassword: b.ownPassword === true }); if (b.start !== false) s.start(); io.emit("bots-changed"); res.json({ ...botsPayload(), created: { id: s.id, name: s.account.name } }); } catch (e) { res.status(400).json({ error: e.message }); } });
app.get("/api/bots-stagger", (req,res) => res.json(bots.staggerRange()));
app.put("/api/bots-stagger", (req,res) => { try { res.json(bots.setStaggerRange(req.body || {})); } catch (e) { res.status(400).json({ error: e.message }); } });
app.post("/api/bots/:id/storage", withBot((s, isStorage, req, res) => { bots.setStorageBot(s.id); io.emit("bots-changed"); res.json(botsPayload()); }));
app.post("/api/bots/:id/login", withBot((s, isStorage, req, res) => { const on = !!req.body?.on; if (!on && isStorage) { queue.cancelAll(); require("./bot/movement-test").stop(); } bots.setLogin(s.id, on); io.emit("bots-changed"); res.json(botsPayload()); }));
app.post("/api/bots-login", (req,res) => {
  try {
    const on = !!req.body?.on; const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number) : null;
    const sid = bots.storageBotId();
    if (!on && (!ids || ids.includes(sid))) { queue.cancelAll(); require("./bot/movement-test").stop(); }
    bots.setLoginMany(ids, on).catch(e => console.error(e));
    io.emit("bots-changed"); res.json(botsPayload());
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post("/api/bots/:id/start", withBot((s, isStorage, req, res) => res.json(s.start())));
app.post("/api/bots/:id/stop", withBot((s, isStorage, req, res) => { if (isStorage) { queue.cancelAll(); require("./bot/movement-test").stop(); } res.json(s.stop()); }));
app.get("/api/bots/:id/chat", withBot((s, isStorage, req, res) => res.json(s.getChatHistory())));
app.post("/api/bots/:id/chat", withBot((s, isStorage, req, res) => { const entry = s.sendChat(String(req.body?.message ?? "")); res.json({ ok: true, message: "Sent to the Minecraft server.", entry }); }));
app.delete("/api/bots/:id/chat", withBot((s, isStorage, req, res) => { s.clearChatHistory(); res.json({ ok: true }); }));
app.post("/api/bots/:id/command", withBot((s, isStorage, req, res) => runCommand(s, isStorage, req, res)));
app.post("/api/bots/:id/movement-test", withBot(async (s, isStorage, req, res) => {
  const movement = require('./bot/movement-test');
  if (req.body?.direction === 'stop') { movement.stop(); return res.json({ ok: true }); }
  if ((isStorage && queue.busy()) || s.getState().status !== 'online' || s.getBot()?.pathfinder?.isMoving?.()) throw Object.assign(new Error('Wait for active movement/tasks and ensure bot is online'), { status: 409 });
  const result = await movement.run(s.getBot(), req.body?.direction);
  log('info', `[${s.account.name}] Manual movement test (client observations only)`, result); res.json(result);
}));
// Each VPN with the IP it currently exits from (checked through the VPN itself).
require("./web/settings-routes").register(app, { bots, io, auth, log });
require("./web/proxy-routes").register(app, { bots, io, log });
app.get("/api/vpns", async (req,res) => {
  const list = vpn.list();
  const checked = await Promise.all(list.map(async v => ({ name: v.name, host: v.host, bots: bots.list().filter(b => b.vpn === v.name || (b.vpn === vpn.AUTO && b.state?.vpnActive === v.name)).map(b => b.vpn === vpn.AUTO ? b.name + " (auto)" : b.name), ...(await vpn.exitIp(v, { maxAgeMs: req.query.refresh ? 0 : 60000 })) })));
  res.json({ vpns: checked });
});

app.delete("/api/tasks/:id", (req,res) => res.json(queue.cancel(Number(req.params.id))));
app.get("/api/tasks", (req,res) => res.json(queue.list()));
app.post('/api/automation/resume',(req,res)=>{queue.resumeAutomation();res.json({ok:true});});
app.get("/api/system/health", (req, res) => res.json(health.status(db, settings.dbPath)));
app.get("/api/logs", (req,res) => res.json(db.prepare("SELECT * FROM logs ORDER BY id DESC LIMIT 100").all()));

// ---- Plugins page ----------------------------------------------------------
// Switching a plugin on or off is saved now and applied on the next start:
// plugins register tasks, routes and timers, so they are never unloaded live.
function pluginList() {
  const off = pluginHost.disabledSet(db);
  return plugins.map(p => {
    const enabled = !off.has(p.name);
    return { name: p.name, title: library.entry(p.name)?.title || p.torikbot?.title || p.name, removing: library.removing(p.name), version: p.version, description: p.description, enabled, loaded: p.loaded, error: p.error,
      restartNeeded: library.removing(p.name) || (p.error ? enabled !== p.enabled : enabled !== p.loaded) };
  });
}
const bootId = Date.now().toString(36);
const pluginInstall = require("./plugins/install");
const pluginsMounted = settings.localOnly || pluginInstall.isMounted(PLUGINS_DIR);
const coreUpdate = require("./system/core-update");
const runningBuild = coreUpdate.buildId(path.resolve(__dirname, ".."));
const coreMounted = settings.localOnly || pluginInstall.isMounted(path.resolve(__dirname, ".."));
const coreInfo = () => ({ ...coreUpdate.status({ runningBuild }), mounted: coreMounted });
const pluginsInfo = () => ({ plugins: pluginList(), supervised: settings.supervised, busy: queue.busy(), bootId,
  upload: { enabled: auth.enabled, own: library.available || store.on, mounted: pluginsMounted }, auth: auth.enabled, installed: installedSinceBoot, storeOn: store.on, updates: offers.list().filter(p => p.update && !p.removing).length, library: library.available ? library.list() : null, core: coreInfo() });
const installedSinceBoot = [];
// Get plugins: what came with the program and what the website has (plugins/offers.js).
const offers = require("./plugins/offers").create({ library, store, core: require("../package.json").version,
  put: (zip, expect) => pluginInstall.installZip(zip, PLUGINS_DIR, { requireFrom: __dirname, expect, complete: true }),
  putAside: (zip, expect) => pluginInstall.putAside(zip, PLUGINS_DIR, { requireFrom: __dirname, expect, complete: true }), waiting: name => pluginInstall.waitingVersion(PLUGINS_DIR, name),
  onAdded: name => pluginHost.setEnabled(db, name, true), onPut: name => installedSinceBoot.push(name) });
const offersInfo = () => ({ offers: offers.list(), store: store.status(), ...pluginsInfo() });
app.get("/api/plugins/offers", async (req,res) => { if (req.query.cached !== "1") await store.refresh({ force: req.query.check === "1" }); res.json(offersInfo()); });
app.post("/api/plugins/offers", async (req,res) => {
  try {
    const r = await offers.install(req.body?.names);
    for (const [word, l] of Object.entries(r)) if (l.length) log("info", `Plugins ${word} on the Get plugins page: ${l.join(", ")}; they load after restart`);
    res.json({ ...r, ...offersInfo() });
  } catch (e) { log("warn", `Get plugins: ${e.message}`); res.status(e.status || 400).json({ error: e.message }); }
});
app.get("/api/plugins", (req,res) => { store.refresh(); res.json(pluginsInfo()); });   // the website's answer counts from the next look
// A plugin that is there may be running, so its new copy waits for the restart (plugins/install.js).
function uploadOwn(zip) {
  const options = { requireFrom: __dirname, complete: true }, { name, version } = pluginInstall.readPlugin(zip, PLUGINS_DIR, options), previousVersion = library.versionOf(name);
  if (!previousVersion) { const r = pluginInstall.installZip(zip, PLUGINS_DIR, options); pluginHost.setEnabled(db, name, true); return r; }
  pluginInstall.putAside(zip, PLUGINS_DIR, options);
  return { name, version, previousVersion, replaced: true, waiting: true, missingPackages: [] };
}
// Upload a plugin zip. TorikBot's own plugins (from the library, or in the website's signed list) can always be
// added, like on the Get plugins page. Any other one needs the dashboard password to be set, because a plugin
// runs its code on the server, and the owner's yes.
app.post("/api/plugins/upload", express.raw({ type: () => true, limit: "60mb" }), async (req,res) => {
  if (!req.body?.length) return res.status(400).json({ error: "Choose a .zip file" });
  let official = library.official(req.body) || store.official(req.body);
  if (!official && store.on) { await store.refresh(); official = store.official(req.body); }   // downloaded from the website
  if (!official && !auth.enabled) return res.status(403).json({ error: "This plugin isn't one of TorikBot's own. " + (settings.localOnly ? "Set a dashboard password in Settings → General first. " : "Set DASHBOARD_PASSWORD in .env first. ") + "Such a plugin can do anything on your computer that TorikBot can, so it is only allowed when the dashboard has a password." });
  if (library.available && !official && req.query.trust !== "1") return res.status(409).json({ unknown: true, error: "This plugin isn't one of TorikBot's own. A plugin can do anything on your computer that TorikBot can, so only add it if you trust where you got it." });
  try {
    const r = official ? uploadOwn(req.body) : pluginInstall.installZip(req.body, PLUGINS_DIR, { requireFrom: __dirname });
    if (!r.waiting) pluginInstall.dropWaiting(PLUGINS_DIR, r.name);   // the uploaded copy wins
    installedSinceBoot.push(r.name); library.keep(r.name);
    log("warn", `Plugin ${r.name} ${r.replaced ? `updated${r.previousVersion ? " from " + r.previousVersion : ""}` : "installed"}${r.version ? " to " + r.version : ""} from the dashboard; loads after restart`, { files: r.files, missingPackages: r.missingPackages });
    res.json({ result: r, ...pluginsInfo() });
  } catch (e) {
    log("warn", `Plugin upload refused: ${e.message}`);
    res.status(400).json({ error: e.message });
  }
});
// One click on the Plugins page: add a plugin from the library, or take one out.
app.post("/api/plugins/library/:name", (req,res) => {
  try {
    const added = library.add(req.params.name);
    for (const n of added) { installedSinceBoot.push(n); pluginHost.setEnabled(db, n, true); }
    if (added.length) log("info", `Plugins added from the dashboard: ${added.join(", ")}; they load after restart`);
    res.json({ added, ...pluginsInfo() });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});
app.post("/api/plugins/library/:name/keep", (req,res) => { library.keep(req.params.name); res.json(pluginsInfo()); });
app.delete("/api/plugins/library/:name", (req,res) => {
  try {
    if (!library.available) return res.status(404).json({ error: "This install has no plugin library" });
    const i = installedSinceBoot.indexOf(req.params.name); if (i >= 0) installedSinceBoot.splice(i, 1);
    library.remove(req.params.name);
    log("info", `Plugin ${req.params.name} is removed at the next start; its saved data stays`);
    res.json(pluginsInfo());
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});
// ---- Core updates (Plugins page) -------------------------------------------
// Upload a core zip (releases/core.zip). It is checked and staged now; system/core-guard.js
// installs it on the next start, keeps a backup and puts the old core back if it fails.
function coreUpdateRefusal() {
  if (!auth.enabled) return (settings.localOnly ? "Set a dashboard password in Settings → General first. " : "Set DASHBOARD_PASSWORD in .env first. ") + "A core update runs its code on your server, so it is only allowed when the dashboard has a password.";
  if (!settings.supervised) return "This install doesn't restart itself, and a core update needs that to install and to roll back. Under Docker, set TORIKBOT_SUPERVISED: \"true\" in docker-compose.yml (it is there by default).";
  return null;
}
app.post("/api/system/core/upload", express.raw({ type: () => true, limit: "60mb" }), (req,res) => {
  const refusal = coreUpdateRefusal();
  if (refusal) return res.status(403).json({ error: refusal });
  if (!req.body?.length) return res.status(400).json({ error: "Choose a .zip file" });
  try {
    const r = coreUpdate.stageZip(req.body);
    log("warn", `Core ${r.version || "?"} (build ${r.build}) uploaded from the dashboard; installs on restart`, { files: r.files, missingPackages: r.missingPackages, dependenciesChanged: r.dependenciesChanged });
    res.json({ result: r, ...pluginsInfo() });
  } catch (e) {
    log("warn", `Core upload refused: ${e.message}`);
    res.status(400).json({ error: e.message });
  }
});
app.post("/api/system/core/rollback", (req,res) => {
  const refusal = coreUpdateRefusal();
  if (refusal) return res.status(403).json({ error: refusal });
  try {
    const r = coreUpdate.stageBackup({ id: req.body?.id });
    log("warn", `Previous core ${r.version || "?"} (build ${r.build}) staged from backup ${r.fromBackup}; installs on restart`);
    res.json({ result: r, ...pluginsInfo() });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.delete("/api/system/core/staged", (req,res) => {
  if (coreUpdate.discardStaged()) log("info", "Staged core update discarded from the dashboard");
  res.json(pluginsInfo());
});
// A rollback is written before this core starts; a successful install is confirmed
// about 15 seconds after the dashboard is up. Log each result once.
function reportCoreUpdate() {
  const last = coreUpdate.takeUnseenResult();
  if (last?.ok) log("info", `Core update installed: ${last.previousVersion || "?"} → ${last.version || "?"} (build ${last.build || "?"})${last.fromBackup ? " (went back to an earlier core from the dashboard)" : ""}`);
  else if (last) log("error", `Core update to ${last.version || "?"} failed${last.rolledBack ? " and the previous core was put back" : ""}: ${last.error || "unknown error"}`);
}
reportCoreUpdate();
// ---- Error reports to the website (system/reporter.js) ---------------------
// Off until the owner says yes on the Errors page or with TORIKBOT_REPORTS=on.
const reportDataDir = process.env.TORIKBOT_DATA_DIR || path.resolve(__dirname, "../../data");
const savedOwner = () => { try { return require("./bot/owner").get(); } catch { return ""; } };   // older cores have no owner.js
const trustedNames = () => { try { return db.prepare("SELECT name FROM trusted_players").all().map(r => r.name); } catch { return []; } };   // the trusted-players plugin's table
const reporter = require("./system/reporter").create({
  dataDir: reportDataDir, core: require("../package.json").version, settings, log,
  bots: () => bots.list().map(b => ({ name: b.name, username: b.username })),
  players: () => [settings.owner, savedOwner(), ...trustedNames(), ...bots.list().flatMap(b => Object.keys(bots.get(b.id)?.getBot?.()?.players || {}))].filter(Boolean),
  hosts: () => { const s = require("./bot/server-address").get(); return [s.host, s.defaults?.host, settings.host]; },
  server: () => require("./bot/server-address").get(),
  vpns: () => [...vpn.list().flatMap(v => [v.host, v.name]), ...proxies.words()],
  plugins: () => plugins
}).start({ errorLog });
require("./system/reporter").routes(app, reporter, errorLog);
// A plugin that can't even be read isn't logged by the plugin host.
for (const p of plugins) if (/^Could not read plugin/.test(p.error || "")) reporter.record({ kind: "plugin_load", component: p.name, version: p.version, message: p.error });
for (const ms of [20000, 60000, 150000]) setTimeout(reportCoreUpdate, ms).unref();

// Read synchronously by the dashboard before app.js, so it can hide pages of plugins that are off.
// Plugin dashboard files: a plugin's public/ folder is served at /plugins/<name>/,
// and its public/ui.js (if any) is loaded into the dashboard before app.js.
const fs = require("fs");
const pluginUi = [];
for (const p of plugins.filter(p => p.loaded)) {
  const pub = path.join(p.dir, "public");
  if (!fs.existsSync(pub)) continue;
  app.use(`/plugins/${encodeURIComponent(p.name)}`, express.static(pub, { maxAge: 0 }));
  if (fs.existsSync(path.join(pub, "ui.js"))) pluginUi.push(`/plugins/${encodeURIComponent(p.name)}/ui.js?v=${encodeURIComponent(p.version || "0")}-${bootId}`);
}
// What a page tells about plugins that aren't used: { plugin: { chests: ["take","put"], notes: [text] } },
// from the "without" part of each plugin's package.json ("a,b" = none of these).
const pageNotes = Object.fromEntries(plugins.filter(p => p.loaded && p.torikbot).map(p => [p.name, {
  chests: standalone.on.chests ? p.torikbot.chests || [] : [],
  notes: Object.entries(p.torikbot.without || {}).filter(([names]) => names.split(",").every(n => !uses(n))).map(([names, text]) => ({ without: names.split(",").map(n => library.entry(n)?.title || n), text }))
}]).filter(([, v]) => v.chests.length || v.notes.length));
app.get("/api/plugins.js", (req,res) => {
  const loaded = plugins.filter(p => p.loaded).map(p => p.name);
  // Plugin scripts call TorikUI.registerPage(...) before app.js runs; app.js builds those pages.
  res.type("application/javascript").set("Cache-Control", "no-store")
    .send(`window.torikPlugins=${JSON.stringify({ loaded, pages: registry.pagesByPlugin, auth: auth.enabled, localOnly: settings.localOnly, proxies: proxies.enabled(), yourChests: standalone.on.chests, homeTrip: standalone.on.trip, pageNotes })};
${settings.localOnly ? 'document.documentElement.classList.add("local-only");' : ""}
${proxies.enabled() ? 'document.documentElement.classList.add("no-vpn");' : ""}
window.TorikUI={queue:[],registerPage(page){this.queue.push(page);}};
${[...(standalone.on.chests || standalone.on.trip ? [`/js/your-chests.js?v=${bootId}`] : []), ...pluginUi].map(src => `document.write(${JSON.stringify(`<script src="${src}"></script>`)});`).join("\n")}`);
});
app.put("/api/plugins/:name", (req,res) => {
  const plugin = plugins.find(p => p.name === req.params.name);
  if (!plugin) return res.status(404).json({ error: "No such plugin" });
  if (typeof req.body?.enabled !== "boolean") return res.status(400).json({ error: "enabled must be true or false" });
  pluginHost.setEnabled(db, plugin.name, req.body.enabled);
  log("info", `Plugin ${plugin.name} ${req.body.enabled ? "enabled" : "disabled"} from the dashboard; applies after restart`);
  res.json(pluginsInfo());
});
app.post("/api/system/restart", (req,res) => {
  if (!settings.supervised) return res.status(409).json({ error: "This install does not restart itself. Restart it yourself (for Docker: docker compose restart)." });
  log("warn", "Restart requested from the dashboard");
  res.json({ ok: true, message: "Restarting: the running task stops at a safe point, the bots leave one at a time, then TorikBot starts again and the task carries on. This page reloads when it's back." });
  // Docker's restart policy starts the app again after it exits.
  setTimeout(() => { shutdown(); }, 300);
});

// Plugin routes live under /api too, so the rc.18 dashboard URLs keep working.
app.use("/api", pluginRouter);
app.get(['/overview','/bot-control','/tasks','/logs','/errors','/settings','/plugins','/get-plugins','/your-chests',...registry.pages],(req,res)=>res.sendFile(path.join(__dirname,'../public/index.html')));
// Any other single-segment page (e.g. /storage while its plugin is off) opens the
// dashboard, which falls back to Overview.
app.get(['/bot/:id','/bot/:id/:page'],(req,res)=>res.sendFile(path.join(__dirname,'../public/index.html')));
app.get(/^\/(?!api\/|socket\.io\/)[\w-]+\/?$/,(req,res)=>res.sendFile(path.join(__dirname,'../public/index.html')));

// ---- Live updates ----------------------------------------------------------
io.on("connection", socket => {
  socket.emit("status", { ...pluginStatus(), bot: bot.getState() });
  socket.emit("tasks", queue.list());
  socket.emit("minecraft-chat-history", bot.getChatHistory());
});
// At most 2 "status" pushes a second; the newest state wins (rc.64).
{ let pending = null, timer = null, lastAt = 0;
  const flush = () => { timer = null; lastAt = Date.now(); const st = pending; pending = null; io.emit("status", { ...pluginStatus(), bot: st }); };
  bot.events.on("state", state => {
    pending = state;
    if (!timer) { timer = setTimeout(flush, Math.max(0, 500 - (Date.now() - lastAt))); timer.unref?.(); }
    if (state.status === "online" && !shuttingDown) queue.processQueue();
  });
}
bot.events.on("chat", entry => io.emit("minecraft-chat", entry));
bot.events.on("chat-cleared", () => io.emit("minecraft-chat-cleared"));
bots.events.on("state", state => io.emit("bot-state", state));
bots.events.on("roles-changed", () => io.emit("bots-changed"));
bots.events.on("chat", (botId, entry) => io.emit("bot-chat", { botId, entry }));
bots.events.on("chat-cleared", botId => io.emit("bot-chat-cleared", { botId }));
bots.events.on("storage-bot", () => io.emit("bots-changed"));
bots.events.on("storage-helpers", () => { io.emit("bots-changed"); queue.processQueue().catch(() => {}); });
queue.events.on("changed", task => io.emit("task", task));
queue.events.on("progress", task => io.emit("scan-progress",task));
for (const [from, to] of [["task", "task"], ["progress", "scan-progress"], ["changed", "bots-changed"]]) storages.events.on(from, t => io.emit(to, t));   // with storage: its number
logEvents.on("log", entry => io.emit("log", entry));
errorLog.onEntry(entry => io.emit("error-log", entry));

// ---- Scheduler -------------------------------------------------------------
setInterval(()=>{
 if (shuttingDown) return;   // bots are leaving: start nothing new
 for (const { name, fn } of registry.ticks) {
  try { fn(); } catch (e) { log('warn', `[${name}] Scheduled check failed`, { error: e.message }); }
 }
 queue.processQueue().catch(e=>log("error","Queue polling failed",{error:e.message}));
 storages.tick();
},2000).unref();

server.listen(settings.webPipe ? { path: settings.webPipe } : { port: settings.webPort, host: settings.webHost }, () => {
  log("info", `TorikBot dashboard ${settings.webPipe ? "ready for its window" : `listening on ${settings.webHost}:${settings.webPort}`} (core ${require("../package.json").version}, build ${runningBuild || "?"})`);
  // The dashboard is up: a just-installed core update passes its trial in 15 seconds.
  require("./system/core-guard").ready();
  bot.autoStart().catch(e => log("error", "Auto start failed", { error: e.message }));
});

// Last-resort watchdog: never start a second job while an abandoned async handler
// could still modify the inventory/database. Reset the session, then restart the
// process only if cooperative cancellation fails to settle.
// rc.65: every storage bot's running task is watched (one per lane).
const resetForTasks=new Set();
setInterval(()=>{
 const tasks=cancellation.list();
 for(const id of [...resetForTasks])if(!tasks.some(t=>t.id===id))resetForTasks.delete(id);
 for(const task of tasks){
 // A stop for shutdown is not a stuck cancellation: the bots are leaving anyway (rc.60).
 if(!task?.requestedAt||shuttingDown)continue;
 const age=Date.now()-task.requestedAt;
 if(age>=8000&&!resetForTasks.has(task.id)){resetForTasks.add(task.id);const s=task.botId!=null?bots.get(task.botId):null;const live=s?s.getBot():bot.getBot();if(live)(s||bot).resetSession(live,'Cancellation watchdog: ending stuck session');}
 if(age>=20000){
  log('error',`Task #${task.id} did not stop after cancellation; restarting service with plugin journals intact`);
  const at=storages.forTask(task.id)||{db,queue};
  at.db.prepare("UPDATE tasks SET status='cancelled',error='Cancellation watchdog restarted service; inspect any transfer hold',completed_at=CURRENT_TIMESTAMP WHERE id=? AND status='running'").run(task.id);
  at.queue.pauseAutomation();process.exit(1);
 }
 }
},1000).unref();

// Bots leave one at a time (see Manage bots), within STOP_STAGGER_MAX_SECONDS so Docker's
// stop_grace_period isn't exceeded. A second Ctrl+C / SIGTERM leaves at once.
var shuttingDown = false;   // var: state events can fire before this line runs
const stopStaggerMs = () => Math.max(0, Number(process.env.STOP_STAGGER_MAX_SECONDS ?? 20)) * 1000;
async function shutdown() {
  if (shuttingDown) { log("warn", "Stopping now without waiting"); await bot.disconnect(); process.exit(0); }
  shuttingDown = true;
  reporter.stopAsked();
  const started = Date.now();
  setTimeout(() => process.exit(0), stopStaggerMs() + 15000).unref();
  // The running task stops at its next safe point first (at most 10 s) and resumes after the
  // restart (rc.60). Then plugins shut down and the bots leave.
  try { const ms = Math.min(10000, stopStaggerMs()); await Promise.all([queue.stop(ms), storages.stop(ms)]); } catch {}
  try { await pluginHost.shutdownPlugins(plugins, registry); } catch {}
  try { standalone.stop(); } catch {}
  storages.close();
  await bot.disconnect({ staggered: true, maxTotalMs: Math.max(0, stopStaggerMs() - (Date.now() - started)) });
  await new Promise(r => setTimeout(r, 500));
  io.close(); server.close(() => process.exit(0));
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
// Windows: the console window was closed, or Ctrl+Break.
if (process.platform === "win32") { process.on("SIGHUP", shutdown); process.on("SIGBREAK", shutdown); }

// One bad packet, plugin or Mineflayer bug must not take the dashboard and every bot down
// (2026-12-11). The error and its stack go to the console and the Activity Log, and the
// app keeps running. More than 20 in a minute means something is badly wrong: exit then,
// and Docker (restart: unless-stopped) starts TorikBot again.
let recentCrashes = [];
function survive(kind, err) {
  const message = err?.message || String(err);
  const stack = String(err?.stack || message).split("\n").slice(0, 15).join("\n");
  console.error(`[${kind}] ${stack}`);
  try { log("error", `Caught an error that would have crashed TorikBot (${kind}): ${message}`, { stack }); } catch {}
  recentCrashes = recentCrashes.filter(t => Date.now() - t < 60000);
  recentCrashes.push(Date.now());
  if (recentCrashes.length > 20) { console.error("More than 20 crashes in a minute; exiting so Docker restarts TorikBot"); process.exit(1); }
}
// Freeze detector: a worker thread watches a heartbeat the main thread writes every second.
// If the main thread stops (a stuck loop), nothing else can log, so the worker writes
// straight to stderr (a worker's console goes through the main thread). It also asks the
// built-in inspector (loopback only, inside the container) to pause the main thread for a
// moment and prints the JavaScript stack it is stuck in, then lets it run on.
try {
  const { Worker } = require("node:worker_threads");
  let inspectorUrl = null;
  try { const inspector = require("node:inspector"); if (!settings.localOnly && !inspector.url()) inspector.open(0, "127.0.0.1", false); inspectorUrl = inspector.url() || null; } catch {}
  const beat = new Int32Array(new SharedArrayBuffer(4));
  const t0 = Date.now();
  setInterval(() => Atomics.store(beat, 0, Math.floor((Date.now() - t0) / 1000)), 1000).unref();
  const w = new Worker(`
    const { workerData } = require("node:worker_threads");
    const fs = require("node:fs");
    // The main thread can't report its own freeze, so the note is written here.
    const note = frames => { try { const s = require(workerData.spool); s.note(s.dirFor(workerData.dataDir), { kind: "freeze", component: "core", version: workerData.core, message: "TorikBot's main thread was stuck", stack: frames ? "Main thread stuck\\n" + frames : null, uptimeSec: Math.floor((Date.now() - t0) / 1000), rssMb: Math.round(process.memoryUsage().rss / 1048576) }); } catch {} };
    const beat = new Int32Array(workerData.sab), t0 = workerData.t0;
    const out = s => { try { fs.writeSync(2, s + "\\n"); } catch {} };
    function stack() {
      if (!workerData.url || typeof WebSocket !== "function") { note(null); return out("[freeze] (no stack: inspector or WebSocket not available)"); }
      let ws, id = 0, done = false, frames = null; const scripts = {};
      const finish = () => { if (done) return; done = true; note(frames); try { ws.close(); } catch {} };
      setTimeout(finish, 5000);
      try { ws = new WebSocket(workerData.url); } catch (e) { finish(); return out("[freeze] no stack: " + e.message); }
      const send = (method, params = {}) => ws.send(JSON.stringify({ id: ++id, method, params }));
      ws.onopen = () => { send("Debugger.enable"); send("Debugger.pause"); };
      ws.onerror = e => { out("[freeze] no stack: " + (e.message || "inspector connection failed")); finish(); };
      ws.onmessage = ev => {
        let m; try { m = JSON.parse(ev.data); } catch { return; }
        if (m.method === "Debugger.scriptParsed") scripts[m.params.scriptId] = m.params.url;
        if (m.method === "Debugger.paused") {
          const lines = m.params.callFrames.slice(0, 25).map(f => "    at " + (f.functionName || "(anonymous)") + " (" + String(scripts[f.location.scriptId] || f.url || "?").replace("file://", "") + ":" + (f.location.lineNumber + 1) + ":" + (f.location.columnNumber + 1) + ")");
          frames = lines.join("\\n");
          out("[freeze] main thread is stuck here:\\n" + frames);
          send("Debugger.resume"); send("Debugger.disable"); setTimeout(finish, 300);
        }
      };
    }
    let warned = 0;
    setInterval(() => {
      const behind = Math.floor((Date.now() - t0) / 1000) - Atomics.load(beat, 0);
      if (behind >= 15 && (!warned || behind - warned >= 60)) {
        warned = behind;
        out("[freeze] TorikBot's main thread has been stuck for " + behind + "s (memory: " + Math.round(process.memoryUsage().rss / 1048576) + " MB)");
        stack();
      }
      if (behind < 5) warned = 0;
    }, 5000);
  `, { eval: true, workerData: { sab: beat.buffer, t0, url: inspectorUrl, spool: require.resolve("./system/report-spool"), dataDir: reportDataDir, core: require("../package.json").version } });
  w.unref();
  setInterval(() => { const m = process.memoryUsage(); if (m.heapUsed > 1.5 * 1024 ** 3) console.error(`[memory] heap ${Math.round(m.heapUsed / 1048576)} MB, rss ${Math.round(m.rss / 1048576)} MB`); }, 60000).unref();
} catch (e) { console.error("Freeze detector not started:", e.message); }
process.on("uncaughtException", err => survive("uncaughtException", err));
process.on("unhandledRejection", err => survive("unhandledRejection", err));
