// Plugin host. A plugin is a folder whose index.js exports:
//   { name, apiVersion, init(ctx), shutdown?(), description? }
// Plugins are found in plugins/ (plus PLUGIN_PATHS) and switched on or off from
// the dashboard's Plugins page; a change takes effect on the next start.
// init(ctx) receives everything the plugin may use from core (see createContext).
// Plugins never require core files directly, so they can live in their own repo.
const path = require("path");
const express = require("express");
const meter = require("../system/load/meter");

const API_VERSION = 1;
const ROOT = path.resolve(__dirname, "../../..");

// Is this plugin installed and switched on? Known before any plugin loads, by its folder or its
// package name (a PLUGIN_PATHS folder can be called anything).
function uses(core, name) {
  return !disabledSet(core.db).has(name) && discover(core.settings, core.pluginsDir).some(dir => {
    if (path.basename(dir) === name) return true;
    try { return require(path.join(dir, "package.json")).name === `torikbot-${name}`; } catch { return false; }
  });
}

// rc.148: what a plugin runs (page routes, tasks, checks, listeners) counts as that plugin's share of
// the processor (system/load/meter.js).
const VERBS = new Set(["get", "post", "put", "patch", "delete", "all", "use"]);
const errorHandler = fn => typeof fn === "function" && fn.length === 4;   // Express knows those by their four arguments
function measuredRouter(router, part) {
  const outside = new Proxy(router, { get(target, key) {
    const value = target[key];
    if (!VERBS.has(key) || typeof value !== "function") return value;
    return (...args) => { value.apply(target, args.map(a => typeof a !== "function" || a.stack || errorHandler(a) ? a : meter.wrap(part, a))); return outside; };
  } });
  return outside;
}

function createContext(name, core) {
  const part = meter.plugin(name), mine = fn => meter.wrap(part, fn);
  for (const e of [core.connection?.events, core.bots?.events, core.queue?.events]) meter.listen(e);
  const { connection, bots, navigation, cancellation, queue, db, log, settings, router, registry, storages = null } = core;
  const tag = { plugin: name };
  // Without the storage plugin no bot is the storage bot: every bot can take a job.
  const storageOff = !!core.storageOff;
  // Every line a plugin logs is tagged with the plugin, for the Errors page filters.
  const pluginLog = (level, message, details) => log(level, message, details, tag);
  const scoped = (level, message, details) => log(level, `[${name}] ${message}`, details, tag);
  const ctx = {
    apiVersion: API_VERSION,
    name,
    // Minecraft client. getBot() may return null while offline.
    bot: {
      getBot: connection.getBot,
      getState: connection.getState,
      resetSession: connection.resetSession,
      events: connection.events,
      goals: connection.goals,
      // rc.65: the id of the bot the calling code works for (inside a task: the bot running it,
      // which can be a storage helper; elsewhere the storage bot), and runAs(id, fn) to run code
      // as another storage bot (getBot() and per-bot journals then mean that bot).
      id: () => connection.botId ? connection.botId() : (bots ? bots.storageBotId() : null),
      runAs: (id, fn) => connection.runAs ? connection.runAs(id, fn) : fn()
    },
    // All bot accounts. ctx.bot above always means the current storage bot.
    bots: {
      list: () => !bots ? [] : storageOff ? bots.list().map(b => ({ ...b, storageBot: false, storageHelper: false })) : bots.list(),
      storageBotId: () => bots && !storageOff ? bots.storageBotId() : null,
      // fn(fromId, toId) returns an error string to refuse a storage-bot change.
      addStorageBotVeto: fn => bots?.addStorageBotVeto(fn),
      // rc.65 storage helpers: bots that share the storage work (Bots page). storageBotIds() is
      // the storage bot first, then the helpers. fn(id, on) returns an error string to refuse.
      storageBotIds: () => storageOff ? [] : bots?.storageBotIds ? bots.storageBotIds() : [bots?.storageBotId?.()].filter(x => x != null),
      storageHelperIds: () => !storageOff && bots?.storageHelperIds ? bots.storageHelperIds() : [],
      // The storage bots of other storages (storages/index.js) count too, except for the storage
      // plugin itself: each copy of it only works with its own bots.
      isStorageBot: id => storageOff ? false : (bots?.isStorageBot ? bots.isStorageBot(id) : id === bots?.storageBotId?.()) || (name !== "storage" && !!storages?.isStorageBot(id)),
      // For jobs that take from or put into the main storage: refuses a bot of another one (rc.121).
      mainStorageOnly: id => { const why = storages?.refuses(id); if (why) throw Object.assign(new Error(why), { status: 409 }); },
      addStorageHelperVeto: fn => bots?.addStorageHelperVeto?.(fn),
      // fn(mineflayerBot, { id, name }) runs for every new connection of every bot
      // (reconnects too). Attach listeners to that bot object; they end with it.
      onConnect: fn => bots?.onConnect(mine(fn)),
      // Post a line to a bot's dashboard console. kind: "alert" (highlighted) or "info".
      notify: (id, text, kind = "alert") => { if (kind === "alert") try { require("../system/error-log").add({ level: "warn", message: String(text), plugin: name, bot: id, source: "alert" }); } catch {} return bots?.notify(id, text, kind); },
      // fn({ id, name, username }) returns the role(s) this plugin gives that bot, e.g.
      // "fishing". Bots with a role get that role's pages (TorikUI.registerPage with
      // scope "role"). Call rolesChanged() whenever the answer may have changed.
      addRole: fn => bots?.addRoleProvider(fn),
      rolesChanged: () => bots?.rolesChanged(),
      // New accounts, as with "Generate new cracked account" on the Bots page: a random name, the saved
      // default password, the saved login messages. newAccount() makes one (not joined yet) and returns
      // { id, name, username }; join(id) switches its log-in on. A bot the server turned away because of
      // its limit on accounts (or, on a proxy, a ban) has state.refused, the server's own words. It stays off: don't go on
      // making accounts then, and don't try another VPN.
      canMakeAccounts: () => !!bots?.newAccountDefaults?.().hasPassword,
      newAccount: () => { const s = bots.generateAccount({}); bots.events?.emit("roles-changed"); return { id: s.id, name: s.account.name, username: s.account.username }; },
      join: id => { bots.setLogin(id, true); },
      // rc.125, for a bot that is only in the game while a plugin needs it: visit(id) logs it on without
      // touching its Log in switch, leave(id) logs it off and switches that off. stayOut(fn): fn(id) true
      // means "Log in all", the login times and the program's start pass that bot by.
      visit: id => { bots.visit(id, true); },
      leave: id => { bots.visit(id, false, { forGood: true }); },
      stayOut: fn => bots?.addStayOut?.(fn),
      // fn() -> [{ x, z, r }]: coordinates near these are taken out of logs, errors and consoles. A bot
      // with bot.torikSecret() true doesn't show where it is either (system/secret-places.js).
      secretPlaces: fn => require("../system/secret-places").add(fn)
    },
    navigation: { navigate: navigation.navigate, ready: navigation.ready },
    // Bot speed (Settings → General): ask it for delays instead of hard-coding them.
    //   delay(bot, kind, baseMs), wait(bot, kind, baseMs), report(bot, signal),
    //   tuneMovements(bot, movements), mode(). See core/src/bot/speed.js.
    speed: require("../bot/speed"),
    // Helpers shared by several plugins (clicks, open, teleport, finder, chestTitle).
    lib: require("../shared"),
    cancellation,
    db,
    // Between this plugin's copy in the main program and those in threads (threads/hub.js): tell(kind, data),
    // on(kind, fn); await ask(kind, data, ms) gets what answer(kind, fn) says on the other side, or null.
    threads: require("../threads/bus").forPlugin(name),
    // More than one storage (storages/index.js): only the storage plugin sets them up. own: this copy
    // of the plugin runs another storage, { shared: its view of TorikBotShared, storage: { id, name, dimension } }.
    ...(name === "storage" ? { storages, own: core.own || null } : {}),
    log: pluginLog,
    logScoped: scoped,
    config: Object.freeze({ ...settings, dashboardPassword: undefined }),
    tasks: {
      register: (type, ...rest) => { (registry.taskOwners ||= {})[type] = name; return queue.register(type, ...rest.map(mine)); }, addGate: queue.addGate, enqueue: queue.enqueue, active: queue.active,
      // enqueue(type, payload, { botId }) pins a task to one bot. register options lanes:'any'
      // and exclusive (rc.65) let storage helpers run a task type. busy(id)/blocker(id): one
      // bot's lane (default the storage bot); anyBusy(); lanes() lists every storage bot's lane.
      list: queue.list, busy: (...id) => (id[0] != null && name !== "storage" && storages?.workerFor(id[0])?.queue || queue).busy(...id), anyBusy: queue.anyBusy, lanes: queue.lanes, blocker: queue.blocker, cancel: queue.cancel, cancelAll: queue.cancelAll,
      processQueue: queue.processQueue, events: queue.events,
      automationPaused: queue.automationPaused, pauseAutomation: queue.pauseAutomation, resumeAutomation: queue.resumeAutomation
    },
    // Express router mounted at /api. Route paths are relative to /api.
    http: measuredRouter(router, part),
    // Local dashboard commands, matched on the whole lower-cased input (e.g. "scan").
    commands: { register: (command, handler) => registry.commands.set(command.toLowerCase(), mine(handler)) },
    // fn() returns fields merged into /api/status and the socket "status" event.
    status: { add: fn => registry.status.push(mine(fn)) },
    // Extra dashboard routes that should serve the single-page app.
    ui: { addPage: route => { registry.pages.push(route); (registry.pagesByPlugin[name] ||= []).push(route); } },
    schedule: {
      // Runs on core's 2-second scheduler, before the queue is polled.
      tick: fn => registry.ticks.push({ name, fn: mine(fn) }),
      // Independent interval, cleared on shutdown.
      every: (ms, fn) => {
        const run = mine(fn), timer = setInterval(() => { try { const r = run(); r?.catch?.(e => scoped("warn", "Scheduled job failed", { error: e.message })); } catch (e) { scoped("warn", "Scheduled job failed", { error: e.message }); } }, ms);
        timer.unref?.();
        registry.timers.push(timer);
        return timer;
      }
    }
  };
  return ctx;
}

// Available plugins: every folder under plugins/ with an index.js, plus any extra
// folders listed in PLUGIN_PATHS (for a plugin kept in its own repository).
function discover(settings, pluginsDir = path.join(ROOT, "plugins")) {
  const fs = require("fs");
  const dirs = [];
  const base = pluginsDir;
  if (fs.existsSync(base)) for (const entry of fs.readdirSync(base, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isDirectory() && !entry.name.startsWith(".") && fs.existsSync(path.join(base, entry.name, "index.js"))) dirs.push(path.join(base, entry.name));
  }
  for (const extra of settings.pluginPaths || []) dirs.push(path.isAbsolute(extra) ? extra : path.join(ROOT, extra));
  return dirs;
}

// Which plugins the user switched off on the Plugins page (core settings table).
function disabledSet(db) {
  try { return new Set(JSON.parse(db.prepare("SELECT value FROM settings WHERE key='plugins_disabled'").get()?.value || "[]")); }
  catch { return new Set(); }
}
function setEnabled(db, name, enabled) {
  const off = disabledSet(db);
  if (enabled) off.delete(name); else off.add(name);
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('plugins_disabled',?)").run(JSON.stringify([...off].sort()));
}

function readMeta(dir, plugin) {
  let pkg = {};
  try { pkg = require(path.join(dir, "package.json")); } catch {}
  return { name: plugin?.name || path.basename(dir), version: pkg.version || null, description: plugin?.description || pkg.description || "", dir, torikbot: pkg.torikbot || {} };
}

// Loads every enabled plugin. A plugin that fails to load is reported, not fatal,
// so one broken plugin never stops the bot from starting.
function loadPlugins(core) {
  const records = [];
  const off = disabledSet(core.db);
  for (const dir of discover(core.settings, core.pluginsDir)) {
    let plugin = null, record;
    if (core.skip?.(dir, readMeta(dir, null))) continue;   // a thread with a group of bots (threads/group.js) needs only some
    try { plugin = meter.forPart(meter.plugin(path.basename(dir)), () => require(dir)); record = readMeta(dir, plugin); }
    catch (e) { records.push({ ...readMeta(dir, null), enabled: true, loaded: false, error: `Could not read plugin: ${e.message}` }); continue; }
    record.enabled = !off.has(record.name);
    record.loaded = false; record.error = null;
    records.push(record);
    if (!record.enabled) { core.log("info", `Plugin disabled: ${record.name}`); continue; }
    try {
      if (!plugin?.name || typeof plugin.init !== "function") throw new Error(`must export { name, apiVersion, init(ctx) }`);
      if (plugin.apiVersion !== API_VERSION) throw new Error(`targets plugin API ${plugin.apiVersion}; this core provides ${API_VERSION}`);
      meter.forPart(meter.plugin(plugin.name), () => plugin.init(createContext(plugin.name, core)));
      record.loaded = true; record.instance = plugin;
      core.log("info", `Plugin loaded: ${plugin.name}`);
    } catch (e) {
      record.error = e.message;
      core.log("error", `Plugin ${record.name} failed to load: ${e.message}`, { stack: String(e.stack || "").split("\n").slice(0, 12).join("\n") }, { plugin: record.name });
    }
  }
  return records;
}

function createRegistry() {
  return { commands: new Map(), status: [], pages: [], pagesByPlugin: {}, ticks: [], timers: [], taskOwners: {} };
}

async function shutdownPlugins(records, registry) {
  for (const t of registry.timers) clearInterval(t);
  for (const r of records.slice().reverse()) { try { await r.instance?.shutdown?.(); } catch {} }
}

module.exports = { readMeta, API_VERSION, createContext, createRegistry, discover, disabledSet, setEnabled, uses, loadPlugins, shutdownPlugins, Router: express.Router };
