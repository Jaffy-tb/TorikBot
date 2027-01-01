// More than one storage.
//
// The main storage is the one there always was: the chests in the main database, sorted by the
// storage bot and its helpers. A base that has to stay apart gets a storage of its own here: its own
// database file (chest list, item index, task queue, settings), its own queue and its own copy of the
// storage plugin, run by its own storage bot. The two share no chest, no task and no bot, because
// neither can see the other's lists. Without another storage nothing in here does anything.
//
// Every bot belongs to one storage: the main one, unless it is a member of another. What plugins use
// (globalThis.TorikBotShared.storages; all of it takes a bot's id):
//   of(id)         the storage API of the bot's own storage (same calls as TorikBotShared.storage), or
//                  null: the bot uses the main storage, or its own isn't ready yet
//   shared(id)     TorikBotShared as that bot should see it: `storage` is its own storage, also when
//                  that is still empty, and what makes things out of the main storage isn't there
//   db(id)         the database with that bot's chests (tables chests, chest_contents ...)
//   dumpOf(id)     what stands in for the dump chest of a member: its own Drop-Off chests, whatever their
//                  name ({ putChests(), accepts(bot, pos) }); null for a bot of the main storage
//   idOf(id)       the number of the bot's storage, null for the main one
//   homeOf(id)     where a member's base is, or null
//   owns(bot, pos) whether this chest is one of the bot's own storage (the same place in another world isn't)
//   refuses(id)    why the bot can't have a job that works with the main storage, or null
const fs = require("fs");
const path = require("path");
const { EventEmitter } = require("events");
const context = require("../tasks/context");
const place = require("../threads/place");
const { createQueue } = require("../tasks/queue");
const { freshCopy } = require("../plugins/fresh-copy");
const { halves } = require("../shared/open");

const KEY = "storages";
const TASKS_EACH = 10_000_000;   // task numbers of storage 3 start at 30,000,000, so a number says whose it is
const COPIED = ["storage_sort_options", "storage_container_types", "storage_click_mode"];   // tastes, nothing about chests
const HEADER = "x-torik-storage";
const MAIN_ONLY = new Set(["crafting", "smelting", "anvil", "kits", "brewing", "controller", "librarian", "trading"]);   // plugins that work with the main storage
const nameOf = v => String(v ?? "").replace(/[<>"`\u0000-\u001f]/g, "").trim().slice(0, 40) || "Storage";
const spot = p => p && [p.x, p.y, p.z].every(v => typeof v === "number" && Number.isFinite(v)) ? { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) } : null;
const fail = (status, message) => Object.assign(new Error(message), { status });

// core: what the plugin host gives plugins (connection, bots, navigation, cancellation, queue, db, log,
// settings). pluginDir: the storage plugin's folder, null when it isn't used.
function createStorages({ core, host, dir, pluginDir }) {
  const { db, bots, connection, log } = core;
  const events = new EventEmitter(), running = new Map();   // id -> the storage at work
  const mainShared = () => (globalThis.TorikBotShared = globalThis.TorikBotShared || {});
  let saved = null;
  // With bots in several threads (threads/hub.js) each storage is at work in one of them. Another thread's
  // changes to the list are taken over into the records that are in use here.
  const elsewhere = id => !place.storageHere(id);
  db.onOtherWrite?.(KEY, () => {
    if (!saved) return; const old = saved.list; saved = null; read();
    saved.list = saved.list.map(r => { const was = old.find(o => o.id === r.id); return was ? Object.assign(was, r) : r; });
    for (const r of saved.list) running.get(r.id)?.meetAll(); bots.rolesChanged?.(); events.emit("changed");
  });
  function read() {
    if (saved) return saved;
    let v = null; try { v = JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(KEY)?.value || "null"); } catch {}
    return saved = { last: Number(v?.last) || 1, list: Array.isArray(v?.list) ? v.list : [] };
  }
  function write() {
    db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(KEY, JSON.stringify(saved));
    bots.rolesChanged?.(); events.emit("changed");
  }
  const records = () => read().list;
  const record = id => records().find(r => r.id === Number(id)) || null;
  const recordOf = botId => botId == null ? null : records().find(r => r.members.includes(Number(botId))) || null;
  const known = id => id != null && !!bots.get(id);

  // ---- one storage at work ----
  function open(rec) {
    const file = path.join(dir, `storage-${rec.id}.db`), own = db.openAnother(file);
    // Task numbers of their own: cancelling, the Errors page and the watchdog go by the number alone.
    if (!own.prepare("SELECT 1 FROM sqlite_sequence WHERE name='tasks'").get()) own.prepare("INSERT INTO sqlite_sequence(name,seq) VALUES('tasks',?)").run(rec.id * TASKS_EACH);
    const works = id => id != null && (id === rec.botId || rec.helpers.includes(id)) && known(id);
    const vetoes = [], hooks = [], registry = host.createRegistry(), router = host.Router();
    // Only this storage's bots exist in here.
    const view = {
      get: id => rec.members.includes(Number(id)) ? bots.get(id) : null,
      storageBotId: () => known(rec.botId) ? rec.botId : null,
      storageHelperIds: () => rec.helpers.filter(id => id !== rec.botId && known(id)),
      storageBotIds: () => [view.storageBotId(), ...view.storageHelperIds()].filter(id => id != null),
      isStorageBot: id => works(Number(id)),
      list: () => bots.list().filter(b => rec.members.includes(b.id)).map(b => Object.assign(b, { storageBot: b.id === rec.botId, storageHelper: rec.helpers.includes(b.id) })),
      addStorageBotVeto: fn => vetoes.push(fn), addStorageHelperVeto: () => {},
      onConnect: fn => { const hook = { fn, seen: new WeakMap() }; hooks.push(hook); for (const id of rec.members) meet(id, bots.get(id)?.getBot?.(), hook); },
      notify: (id, text, kind) => bots.notify(id, text, kind), addRoleProvider: () => {}, rolesChanged: () => bots.rolesChanged?.()
    };
    // A plugin's connection hook runs once for each connection, and again when the bot's part changes.
    function meet(id, bot, hook) {
      if (!bot) return;
      const part = works(id) ? "storage" : "member"; if (hook.seen.get(bot) === part) return; hook.seen.set(bot, part);
      try { hook.fn(bot, { id, name: bots.get(id)?.account?.name }); } catch (e) { say("warn", `Connection hook failed: ${e.message}`); }
    }
    const here = () => { const id = context.botId(); return id != null && works(id) ? id : view.storageBotId(); };
    const session = () => { const id = here(); return id == null ? null : bots.get(id); };
    const say = (level, message, details = null, meta = null) => log(level, `[${rec.name}] ${message}`, details, { plugin: "storage", bot: context.botId() ?? undefined, ...(meta || {}) });
    const conn = {
      getBot: () => session()?.getBot() || null,
      getState: () => session()?.getState() || { id: null, name: null, status: "offline", enabled: false, position: null, health: null, food: null, error: "This storage has no storage bot yet." },
      resetSession: connection.resetSession, events: new EventEmitter(), goals: connection.goals,
      botId: here, runAs: (id, fn) => context.run(id, fn)
    };
    const queue = createQueue({ db: own, log: say, bots: () => view });
    const st = { rec, db: own, queue, registry, router, view, conn, log: say, vetoes, api: null, plugin: null,
      meetAll: () => { for (const id of rec.members) for (const h of hooks) meet(id, bots.get(id)?.getBot?.(), h); },
      met: (bot, id) => { for (const h of hooks) meet(id, bot, h); } };
    // What the storage plugin finds of other plugins: the ones that go by bot, never the main storage's.
    st.shared = Object.create(null, Object.fromEntries(["speed", "autoeat", "homeDump", "combat", "trusted"].map(k => [k, { enumerable: true, get: () => mainShared()[k] }])));
    st.shared.jobs = {};
    routes(st);
    st.plugin = freshCopy(pluginDir);
    require("../system/load/meter").forPart("plugin:storage", () => st.plugin.init(host.createContext("storage", { ...core, connection: conn, bots: view, queue, db: own, log: say, router, registry, storageOff: false, storages: null,
      own: { shared: st.shared, trip: () => { let c = {}; try { c = JSON.parse(db.prepare("SELECT value FROM settings WHERE key='inventory_drop_config'").get()?.value || "{}"); } catch {} return { homeCommand: c.homeCommand, rtpCommand: c.rtpCommand, tripWaitSeconds: c.tripWaitSeconds }; }, storage: { id: rec.id, name: rec.name, dimension: rec.dimension } } })));
    st.api = st.shared.storage;
    for (const [from, to] of [["changed", "task"], ["progress", "progress"]]) queue.events.on(from, t => events.emit(to, { ...t, storage: rec.id }));
    running.set(rec.id, st);
    return st;
  }
  const plainWorld = d => String(d || "").replace(/^minecraft:/, "").replace(/^the_/, "") || null;
  function start() {
    if (!pluginDir) return;
    for (const rec of records()) if (!running.has(rec.id) && !elsewhere(rec.id)) try { open(rec); } catch (e) { log("error", `The storage "${rec.name}" could not be started: ${e.message}`, { stack: String(e.stack || "").split("\n").slice(0, 8).join("\n") }); }
  }

  // ---- the dashboard's routes of one storage (web pages send its number along) ----
  let statusOf = () => ({});
  function routes(st) {
    const { router, queue, registry, conn } = st, wrap = fn => (req, res) => { try { res.json(fn(req)); } catch (e) { res.status(e.status || 400).json({ error: e.message }); } };
    let kept = null, at = 0;
    st.status = () => {
      if (!kept || Date.now() - at > 3000) { kept = {}; at = Date.now(); for (const fn of registry.status) { try { Object.assign(kept, fn()); } catch (e) { st.log("warn", "Status failed", { error: e.message }); } } }
      return { ...kept, storage: st.rec.id, bot: conn.getState(), queueBlocker: queue.busy() ? null : queue.blocker(), automationPaused: queue.automationPaused(), dropoffsPaused: queue.automationPaused() };
    };
    router.get("/status", wrap(() => ({ ...statusOf(), ...st.status() })));
    router.get("/tasks", wrap(() => queue.list()));
    router.post("/tasks/cancel-all", wrap(() => queue.cancelAll()));
    router.delete("/tasks/:id", wrap(req => queue.cancel(Number(req.params.id))));
    router.post("/automation/resume", wrap(() => { queue.resumeAutomation(); return { ok: true }; }));
  }
  function middleware(req, res, next) {
    const asked = req.get(HEADER); if (!asked || asked === "main") return next();
    const st = running.get(Number(asked)); if (!st) return res.status(410).json({ error: "That storage isn't there any more. Reload the page." });
    return st.router(req, res, next);
  }

  // ---- making and changing ----
  function make({ name, dimension = null, at = null, members = [], build = null } = {}) {
    if (!pluginDir) throw fail(409, "The Storage plugin is off");
    const state = read(), id = ++state.last, base = nameOf(name); let own = base;
    for (let n = 2; state.list.some(r => r.name === own); n++) own = `${base} (${n})`;
    const rec = { id, name: own, dimension: plainWorld(dimension), at: spot(at), build, botId: null, helpers: [], members: [], ready: false, createdAt: new Date().toISOString() };
    const st = open(rec);
    for (const key of COPIED) { const v = db.prepare("SELECT value FROM settings WHERE key=?").get(key)?.value; if (v != null) st.db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(key, v); }
    state.list.push(rec); write();
    log("info", `A storage of its own was set up: ${own}`);
    join(id, members);
    return id;
  }
  // Bots join a storage: they leave whichever they were in. The main storage's own bots can't.
  function join(id, botIds) {
    const rec = record(id); if (!rec) throw fail(404, "No such storage");
    const taken = [];
    for (const b of [].concat(botIds).map(Number)) {
      if (rec.members.includes(b) || !known(b)) continue;
      if (bots.isStorageBot(b)) { log("warn", `${bots.get(b).account?.name || `Bot ${b}`} works for the main storage, so it can't join ${rec.name}`); continue; }
      const old = recordOf(b); if (old) { if (old.botId === b) continue; leave(b); }
      rec.members.push(b); taken.push(b);
    }
    if (taken.length) { write(); running.get(rec.id)?.meetAll(); }
    return taken;
  }
  function leave(botId) {
    const b = Number(botId), rec = recordOf(b); if (!rec) return false;
    if (rec.botId === b) { const why = changeRefused(rec); if (why) throw fail(409, why); rec.botId = null; }
    rec.members = rec.members.filter(x => x !== b); rec.helpers = rec.helpers.filter(x => x !== b); write();
    return true;
  }
  function changeRefused(rec) {
    const st = running.get(rec.id); if (!st || rec.botId == null || !known(rec.botId)) return null;
    if (st.queue.anyBusy() || st.queue.active().some(t => t.pin != null)) return "Wait for the storage bot's running task to finish first.";
    for (const v of st.vetoes) { let r = null; try { r = v(rec.botId, null); } catch (e) { r = e.message; } if (r) return r; }
    return null;
  }
  function setStorageBot(id, botId) {
    const rec = record(id), b = Number(botId); if (!rec) throw fail(404, "No such storage");
    if (rec.botId === b) return rec;
    if (!rec.members.includes(b)) throw fail(409, `That bot doesn't belong to ${rec.name}`);
    const why = changeRefused(rec); if (why) throw fail(409, why);
    rec.botId = b; rec.helpers = rec.helpers.filter(x => x !== b); write();
    const st = running.get(rec.id); st?.meetAll();
    log("info", `${bots.get(b)?.account?.name || `Bot ${b}`} is now the storage bot of ${rec.name}`);
    st?.queue.processQueue().catch(() => {});
    return rec;
  }
  function setReady(id, on = true) { const rec = record(id); if (rec && rec.ready !== !!on) { rec.ready = !!on; write(); } }
  function rename(id, name) { const rec = record(id); if (!rec) throw fail(404, "No such storage"); rec.name = nameOf(name); write(); return rec; }
  // Forgets a storage: its bots go back to the main one. The chests in the world and the file stay.
  function remove(id) {
    const rec = record(id); if (!rec) throw fail(404, "No such storage");
    const why = changeRefused(rec); if (why) throw fail(409, why);
    const st = running.get(rec.id); running.delete(rec.id); if (st) close(st);
    saved.list = saved.list.filter(r => r !== rec); write();
    log("info", `The storage ${rec.name} was forgotten; its bots belong to the main storage again`);
  }
  function close(st) {
    for (const t of st.registry.timers) clearInterval(t);
    try { st.plugin?.shutdown?.(); } catch {}
    try { st.db.close(); } catch {}
  }

  // ---- what plugins ask ----
  let empty = null;   // for a storage that couldn't be started: no chests, rather than the main storage's
  const botIds = new WeakMap(), views = new WeakMap(), nothing = Object.freeze({ version: 0 });
  const jobsHere = () => Object.fromEntries(Object.entries(mainShared().jobs || {}).filter(([k]) => !MAIN_ONLY.has(k)));
  const dumps = new WeakMap();
  function dumpOf(id) {
    const r = recordOf(id); if (!r) return null;
    if (!dumps.has(r)) {
      const putChests = () => { try { return running.get(r.id).db.prepare("SELECT id,x,y,z,COALESCE(detected_name,name) AS name FROM chests WHERE role='dropoff' AND enabled=1").all(); } catch { return []; } };
      dumps.set(r, { putChests, accepts: (bot, p) => { const mine = new Set(putChests().map(c => `${c.x},${c.y},${c.z}`)); return mine.has(`${p.x},${p.y},${p.z}`) || halves(bot, p).some(b => mine.has(`${b.position.x},${b.position.y},${b.position.z}`)); } });
    }
    return dumps.get(r);
  }
  const forBuild = build => records().find(r => r.build != null && r.build === build)?.id ?? null;   // the storage of a base that bots built (Base building)
  const api = {
    dumpOf,
    idOfBot: bot => bot ? botIds.get(bot) ?? null : null,   // the id of a mineflayer bot
    idOf: id => recordOf(id)?.id ?? null,
    of: id => { const r = recordOf(id); return r?.ready ? running.get(r.id)?.api || null : null; },
    shared: id => {
      const r = recordOf(id); if (!r) return mainShared();
      const st = running.get(r.id) || r; if (!views.has(st)) views.set(st, new Proxy({}, { get: (_, k) => k === "storage" ? st.api || nothing : MAIN_ONLY.has(k) ? undefined : k === "jobs" ? jobsHere() : mainShared()[k], has: (_, k) => !MAIN_ONLY.has(k) && k in mainShared() }));
      return views.get(st);
    },
    db: id => { const r = recordOf(id); return r ? running.get(r.id)?.db || (empty ||= db.openAnother(":memory:")) : db; },
    homeOf: id => { const r = recordOf(id); if (!r) return null; let v = null; try { v = spot(running.get(r.id)?.db.prepare("SELECT x,y,z FROM chests WHERE role='dropoff' AND enabled=1 ORDER BY id LIMIT 1").get()); } catch {} return v || r.at; },
    owns: (bot, p) => { const r = recordOf(api.idOfBot(bot)), here = plainWorld(bot?.game?.dimension); try { return !!r && (!r.dimension || !here || here === r.dimension) && !!running.get(r.id).db.prepare("SELECT 1 FROM chests WHERE x=? AND y=? AND z=?").get(p.x, p.y, p.z); } catch { return false; } },
    refuses: id => { const r = recordOf(id); return r ? `That bot belongs to ${r.name}, which has a storage of its own. This job works with the main storage, so pick a bot of the main base.` : null; },
    forBuild,
    list: () => records().map(r => ({ id: r.id, name: r.name, ready: r.ready, build: r.build, dimension: r.dimension, storageBotId: known(r.botId) ? r.botId : null, helpers: r.helpers.filter(known), members: r.members.filter(known) }))
  };
  // A member's own storage bot works for storage too: other plugins leave it alone like the main one.
  const isStorageBot = id => { const r = recordOf(id); return !!r && (r.botId === Number(id) || r.helpers.includes(Number(id))); };
  const forTask = id => running.get(Math.floor(Number(id) / TASKS_EACH)) || null;

  bots.setElsewhere?.(id => !!recordOf(id));
  bots.addStorageBotVeto?.((from, to) => { const r = to == null ? null : recordOf(to); return r ? `That bot belongs to ${r.name}, which has a storage of its own.` : null; });
  bots.addStorageHelperVeto?.((id, on) => { const r = on ? recordOf(id) : null; return r ? `That bot belongs to ${r.name}, which has a storage of its own.` : null; });
  bots.addRoleProvider?.(({ id }) => { const r = recordOf(id); return !r ? null : r.botId === id ? "storage" : r.helpers.includes(id) ? "storage-helper" : null; });
  bots.onConnect?.((bot, { id }) => { botIds.set(bot, id); const r = recordOf(id); if (r) running.get(r.id)?.met(bot, id); });

  return {
    ...api, api, events, start, elsewhere, closeOne: id => { const st = running.get(Number(id)); if (st) { running.delete(st.rec.id); close(st); } },
    commands: () => [...running.values()].flatMap(st => [...st.registry.commands.keys()]), middleware, make, join, leave, setStorageBot, setReady, rename, remove, isStorageBot, forTask, get: id => running.get(Number(id)) || null,
    // One storage's storage bot by its id (null: it isn't one).
    workerFor: id => isStorageBot(id) ? running.get(recordOf(id).id) || null : null,
    setStatus: fn => { statusOf = fn; },
    tick: () => { for (const st of running.values()) { for (const { fn } of st.registry.ticks) try { fn(); } catch (e) { st.log("warn", "Scheduled check failed", { error: e.message }); } st.queue.processQueue().catch(e => st.log("error", "Queue polling failed", { error: e.message })); } },
    prune: async fn => { for (const st of running.values()) await fn(st.db, st.log); },
    stop: ms => Promise.all([...running.values()].map(st => st.queue.stop(ms))),
    close: () => { for (const st of running.values()) close(st); running.clear(); }
  };
}
module.exports = { createStorages, HEADER, TASKS_EACH };
