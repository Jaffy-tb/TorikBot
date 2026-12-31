// All bots together: which job runs where, requests from other plugins, pauses, and picking
// work up again after a reconnect or restart.
const { ask, sleep, pretty, createTurnstile } = require("./util");
const catalog = require("./catalog");
const settings = require("./settings");
const { createJob } = require("./job");
const { countOf } = require("./pack");

const err = (status, message) => Object.assign(new Error(message), { status });

function createService({ ctx, store, chestList, lib, speed, Movements }) {
  let closed = false;                // set on shutdown: nothing new starts after that
  const stations = new Map();        // bot id -> what we know about that bot
  const turnstile = createTurnstile();
  const combining = { id: null };
  const shared = () => globalThis.TorikBotShared || {};
  // Other plugins are looked up when needed: they load in any order and may be switched off.
  // For one bot: a bot of a storage of its own (core rc.121) finds that one, and no crafting, anvil or kits of the main base.
  const lookup = shared => ({
    combat: () => shared().combat, controller: () => shared().controller, autoeat: () => shared().autoeat, homeDump: () => shared().homeDump,
    storage: () => shared().storage, anvil: () => shared().anvil, kits: () => shared().jobs?.kits
  });
  const others = lookup(shared), mine = id => lookup(() => shared().storages?.shared(id) || shared());
  const station = id => {
    const key = String(id);
    if (!stations.has(key)) stations.set(key, { id, bot: null, job: null, batch: null, paused: false, orphanChecks: 0, carried: new Set(), memory: {}, busy: Promise.resolve() });
    return stations.get(key);
  };
  const info = id => ctx.bots.list().find(b => String(b.id) === String(id));
  const nameOf = id => info(id)?.name || `bot ${id}`;
  const sayer = id => { const last = new Map(); return (text, kind = "info") => {
    // The same line at most every 30 s.
    if (Date.now() - (last.get(text) || 0) < 30000) return;
    if (last.size > 100) last.clear();
    last.set(text, Date.now()); ctx.bots.notify(id, `Gathering: ${text}`, kind);
  }; };
  const logger = id => (level, text, details) => ctx.log(level, `[${nameOf(id)}] ${text}`, details);
  const inWorld = s => !!s.bot?.entity?.position && !!s.bot.registry;
  const changed = () => { try { ctx.bots.rolesChanged?.(); } catch {} };

  // How many more of this item Storage would keep: it throws away what goes over the limit in its
  // trash rules. null when there is no such rule, or when Storage isn't there: rules it left
  // behind don't count. What gathering bots before this one already carry counts as well, so they
  // don't all bring the same missing stack.
  const totals = new Map();
  function stockRoom(id, name) {
    if (station(id).batch?.keep) return null;   // it isn't for storage
    if (shared().storages?.idOf(id) != null) return null;   // that storage keeps its own rules
    const api = others.storage(), keep = !api?.basic && typeof api?.totals === "function" ? store.trashLimit(name) : null;
    if (keep === null) return null;
    let t = totals.get(name);
    if (!t || Date.now() - t.at > 60000) { const n = ask(() => api.totals(name)); if (!Number.isFinite(n)) return null; totals.set(name, t = { at: Date.now(), n }); }
    let room = keep - t.n;
    for (const s of stations.values()) { if (String(s.id) === String(id)) break; if (s.job && inWorld(s)) room -= countOf(s.bot, i => i.name === name); }
    return room;
  }

  // Starts and stops of one bot happen strictly one after the other.
  const inTurn = (s, fn) => { const p = s.busy.then(fn); s.busy = p.catch(() => {}); return p; };
  async function halt(s) { await s.closing; const j = s.job; if (!j) return false; await j.stop(); if (s.job === j) s.job = null; return true; }

  function launch(s, cfg, batch) {
    const id = s.id, say = s.say ||= sayer(id), log = logger(id), bot = s.bot;
    const job = createJob({
      bot, id, cfg: { ...cfg }, db: ctx.db, store, chestList: role => chestList(role, id), others: mine(id), lib, speed, goals: ctx.bot.goals, Movements, turnstile, combining, stockRoom: name => stockRoom(id, name),
      memory: s.memory, batch, carried: s.carried, ownResources: batch ? ownResources(id) : [], say, log,
      relogin: reason => { if (!ask(() => ctx.bot.resetSession(bot, reason), false)) log("warn", "couldn't log in again: that connection is already gone"); },
      onDelivered: goal => settle(goal, { ok: true, got: goal.got, message: `brought home ${goal.got} ${pretty(goal.item)}` }),
      onFinished: result => ended(s, job, result)
    });
    s.job = job; job.start();
    return job;
  }
  const ownResources = id => { const c = store.config(id); return [...c.resources, ...(c.protect || [])]; };

  function ended(s, job, { status, message }) {
    const { batch } = job;
    s.closing = job.ended; if (s.job === job) s.job = null;
    if (batch) { closeBatch(s, batch, { ok: false, message: message || "the request ended" }); return; }
    store.setOn(s.id, false); changed();
    s.say(status === "done" ? `finished: ${message}` : `stopped: ${message}`, status === "done" ? "info" : "alert");
    logger(s.id)("info", `gathering ${status}: ${message}`);
  }

  // Start the bot's own job if it is on and nothing holds it back.
  function startOwn(s, why) {
    return inTurn(s, async () => {
      if (closed || !store.isOn(s.id) || s.paused || s.batch || !inWorld(s)) return false;
      if (s.job && !s.job.run.stopped) return false;
      await halt(s);
      if (closed) return false;
      launch(s, store.config(s.id), null);
      if (why) s.say(why, "info");
      return true;
    });
  }

  // ---- Requests ----
  function settle(goal, result) { for (const done of goal.callers.splice(0)) done(result); }
  function closeBatch(s, batch, result) {
    if (batch.closed) return; batch.closed = true;
    for (const g of batch.goals) {
      if (!g.done) s.carried.add(g.item);
      settle(g, g.done ? { ok: true, got: g.got, message: "done" } : { ...result, got: g.got, message: result.message === "cancelled" ? "cancelled" : `${result.message}; ${batch.keep ? "has" : "brought"} ${(batch.keep ? g.got : g.brought) || 0} of ${g.count} ${pretty(g.item)}` });
    }
    if (s.batch === batch) s.batch = null;
    changed();
    s.waitingCollects?.splice(0).forEach(again => again());
  }
  function joinable(s) { return !!s.batch && !s.batch.closed && !s.batch.finishing; }
  // keep: the bot keeps what it gathered and the caller takes it from there; nothing is brought home.
  // there: the bot stands at a fresh place already, so it starts without a teleport.
  // hold: what it carries now belongs to that caller, so it isn't thrown away as junk.
  function collect(id, { item, count, reason = "a request", where = "rtp", timeoutMs = 3600000, keep = false, there = false, hold = false, rescue = null } = {}) {
    const s = station(id);
    item = String(item || "").replace(/^minecraft:/, ""); count = Math.max(1, Math.floor(Number(count) || 1));
    if (closed) return Promise.resolve({ ok: false, got: 0, message: "TorikBot is shutting down" });
    if (!inWorld(s)) return Promise.resolve({ ok: false, got: 0, message: "that bot is offline right now" });
    if (!catalog.canGather(s.bot.registry, item) && !catalog.resolve(s.bot.registry, [item]).blocks.length) return Promise.resolve({ ok: false, got: 0, message: `${pretty(item)} can't be gathered: nothing drops it` });
    if (s.batch && (!joinable(s) || !!s.batch.keep !== !!keep)) return new Promise(done => { (s.waitingCollects ||= []).push(() => done(collect(id, { item, count, reason, where, timeoutMs, keep, there, hold, rescue }))); });
    return new Promise(done => {
      const deadline = Date.now() + timeoutMs;
      if (s.batch) {
        const b = s.batch, same = b.goals.find(g => g.item === item && !g.done && g.got < g.count);
        if (same) { same.count += count; same.callers.push(done); } else b.goals.push({ item, count, got: 0, brought: 0, done: false, callers: [done] });
        b.deadline = deadline; b.timeoutMs = timeoutMs; b.late = false;
        s.job?.goalsChanged();
        s.say?.(`added ${count} ${pretty(item)} to what it's gathering (${reason})`, "info");
        return;
      }
      const batch = s.batch = { keep, there, goals: [{ item, count, got: 0, brought: 0, done: false, callers: [done] }], deadline, timeoutMs, finishing: false };
      const own = store.config(id);
      const cfg = { ...own, resources: [item], where: where === "job" && own.where !== "here" && (own.where !== "location" || own.location) ? own.where : "rtp",
        ...(where === "here" ? { where: "here", ...(rescue ? { rtpCommand: rescue } : { rtpCommand: "" }) } : {}), quantity: 0, homeAfter: 0, biomes: [], rtpIfNoneMinutes: 0, dropUnwanted: "always", whenFull: "home", afterHome: "start" };
      delete cfg.protect; delete cfg.dumpBeforeSwitch;
      if (hold) cfg.keepItems = [...new Set([...(cfg.keepItems || []), ...s.bot.inventory.items().map(i => i.name).filter(n => n !== item)])];
      if (keep) { cfg.homeCommand = ""; cfg.homePosition = null; }
      s.say ||= sayer(id); s.say(`${reason}: gathering ${count} ${pretty(item)}`, "info");
      inTurn(s, async () => { await halt(s); if (!batch.closed && inWorld(s)) launch(s, cfg, batch); else closeBatch(s, batch, { ok: false, message: "the bot left the server" }); })
        .catch(e => closeBatch(s, batch, { ok: false, message: e.message }));
    });
  }
  function cancelCollect(id, message = "cancelled") {
    const s = station(id), batch = s.batch; if (!batch) return false;
    closeBatch(s, batch, { ok: false, message });
    inTurn(s, async () => { if (s.job?.batch === batch) await halt(s); });
    return true;
  }

  // ---- What the page and other plugins ask for ----
  const activeOwn = id => { const s = station(id); return s.job && !s.job.batch && !s.job.run.stopped ? s.job : null; };
  const active = id => { const s = station(id); return s.job && !s.job.run.stopped ? s.job : null; };

  function startRefusal(id, bot, cfg) {
    const controller = others.controller(), on = store.isOn(id);
    if (bot.storageBot) return [409, "The storage bot can't gather. Use another bot."];
    if (!controller && store.isFishing(id)) return [409, "This bot goes fishing. Switch its fishing off first."];
    if (controller && !on) { const why = ask(() => controller.allows?.(id, "gathering")); if (why) return [409, String(why)]; }
    if (!controller && !on) for (const [name, job] of Object.entries(shared().jobs || {})) if (name !== "gathering" && ask(() => job.has?.(id), false)) return [409, `${job.label || name} already has this bot. Stop it there first.`];
    if (ask(() => others.combat()?.isFlying?.(id), false)) return [409, "Turn Flight off first (Combat & safety)."];
    if (!cfg.resources.length) return [400, "Nothing is chosen to gather yet. Pick at least one thing."];
    if (cfg.where === "location" && !cfg.location) return [400, "Set the location to work at first."];
    const reg = station(id).bot?.registry;
    if (reg) { const t = catalog.resolve(reg, cfg.resources); if (!t.blocks.length) return [400, t.unknown.join(" ")]; }
    return null;
  }
  async function start(id) {
    const bot = info(id); if (!bot) throw err(404, "No such bot");
    const s = station(bot.id), refusal = startRefusal(bot.id, bot, store.config(bot.id));
    if (refusal) throw err(...refusal);
    store.setOn(bot.id, true); changed();
    s.say ||= sayer(bot.id); logger(bot.id)("info", "gathering switched on");
    if (ask(() => others.controller()?.hold?.(bot.id, "gathering"), false)) { s.paused = true; s.say("it starts when the current request is done", "info"); return; }
    s.paused = false;
    if (s.batch) return;
    await inTurn(s, () => halt(s));
    if (!(await startOwn(s, "starting")) && !inWorld(s)) s.say("it starts when the bot is in the world", "info");
  }
  async function stop(id) {
    const bot = info(id); if (!bot) throw err(404, "No such bot");
    const s = station(bot.id), was = store.isOn(bot.id);
    store.setOn(bot.id, false); s.paused = false; changed();
    if (!s.batch) await inTurn(s, () => halt(s));
    if (was) { (s.say ||= sayer(bot.id))("stopped", "info"); logger(bot.id)("info", "gathering switched off"); }
  }
  async function configure(id, input) {
    const bot = info(id); if (!bot) throw err(404, "No such bot");
    const s = station(bot.id);
    store.update(bot.id, input);
    if (activeOwn(bot.id)) { await inTurn(s, () => halt(s)); await startOwn(s, "working with the new settings"); }
  }
  async function pause(id) {
    const s = station(id); s.paused = true; s.orphanChecks = 0;
    if (s.batch) return;
    if (await inTurn(s, () => halt(s))) await sleep(1500);
  }
  function resume(id) { const s = station(id); s.paused = false; startOwn(s, "going on").catch(() => {}); }

  // Every 10 s: anything that should be working but isn't.
  function supervise() {
    if (closed) return;
    for (const s of stations.values()) {
      if (s.batch && Date.now() > s.batch.deadline + 20 * 60000) cancelCollect(s.id, "it took far too long");
      if (!store.isOn(s.id) || !inWorld(s)) continue;
      if (s.paused && !s.batch) {
        const orphan = !s.bot.torikHold && ask(() => others.controller()?.pausedJob?.(s.id)) !== "gathering";
        s.orphanChecks = orphan ? s.orphanChecks + 1 : 0;
        if (s.orphanChecks < 2) continue;
        s.paused = false; s.orphanChecks = 0; logger(s.id)("info", "nobody holds the pause any more; going on");
      }
      if (!s.batch && !active(s.id)) startOwn(s, "picking the work up again").then(did => { if (did) logger(s.id)("info", "gathering restarted"); }).catch(() => {});
    }
  }

  function connected(bot, { id }) {
    const s = station(id); s.bot = bot;
    const begin = () => { if (s.bot === bot) startOwn(s, "back in the world; going on").catch(() => {}); };
    if (bot.entity?.position) begin(); else bot.once("spawn", () => { setTimeout(begin, 2000).unref?.(); });
    bot.once("end", () => {
      const job = s.job;
      if (job && job.bot === bot) { if (job.batch) closeBatch(s, job.batch, { ok: false, message: "the bot left the server" }); inTurn(s, async () => { if (s.job === job) await halt(s); }); }
      if (s.bot === bot) s.bot = null;
    });
  }

  // ---- The page's data. Slow parts are remembered for a few seconds. ----
  const remembered = new WeakMap();
  function slowParts(s) {
    const hit = remembered.get(s.bot); if (hit && Date.now() - hit.at < 5000) return hit;
    const levelOn = (item, enchant) => (lib.enchants?.of(s.bot, item) || []).find(x => x.name === enchant)?.lvl || 0;
    const describe = item => ({ name: item.name, fortune: levelOn(item, "fortune"), silk: levelOn(item, "silk_touch") > 0 });
    const out = { at: Date.now(), pickaxes: ask(() => s.bot.inventory.items().filter(i => /_pickaxe$/.test(i.name)).map(describe), []) };
    const state = active(s.id) ? s.job.base.combineState() : "starts with the job"; out.combine = typeof state === "string" ? state : "ready";
    remembered.set(s.bot, out);
    return out;
  }
  const words = settings.defaults();
  // What Combat does by itself while a bot gathers, in its own words: the owner starts that from here.
  const safetyNotes = id => { const n = ask(() => shared().combat?.gatheringNotes?.(id), null); return Array.isArray(n) ? n.filter(t => typeof t === "string" && t).slice(0, 8) : []; };
  function view() {
    return {
      defaults: words, aliases: catalog.SHORT_NAMES,
      bots: ctx.bots.list().map(b => {
        const s = station(b.id), cfg = store.config(b.id), here = inWorld(s), slow = here ? slowParts(s) : null, reg = s.bot?.registry;
        const t = reg ? catalog.resolve(reg, cfg.resources) : null, batch = s.batch;
        return {
          id: b.id, name: b.name, storageBot: !!b.storageBot, status: b.state?.status || "offline", running: store.isOn(b.id), config: cfg,
          resolved: t ? { blocks: t.blocks, unknown: t.unknown } : null, job: s.job ? s.job.view() : null,
          request: batch ? { item: batch.goals[0].item, count: batch.goals[0].count, goals: batch.goals.map(g => ({ item: g.item, count: g.count, got: g.got, done: !!g.done })) } : null,
          safety: safetyNotes(b.id),
          paused: s.paused, homeLanding: store.landing(b.id), pickaxes: slow ? slow.pickaxes : null, xpLevel: here ? s.bot.experience?.level ?? null : null, fortuneCombine: slow ? slow.combine : null
        };
      })
    };
  }

  return {
    view, start, stop, configure, pause, resume, supervise, connected, collect, cancelCollect, station,
    position(id) { const p = station(id).bot?.entity?.position; if (!p) throw err(409, "That bot isn't in the game right now"); return { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }; },
    home(id) { const job = activeOwn(id); if (!job) throw err(409, "Nothing to send home: gathering isn't running on this bot"); job.requestTrip("asked for on the page"); },
    goHome(id) { const job = activeOwn(id); if (!job) return false; job.requestTrip("asked to unload"); return true; },
    dumpTrip(id, reason = "asked to unload") { const job = activeOwn(id); return job ? new Promise(done => job.requestTrip(reason, done)) : null; },
    foodTrip(id, reason = "out of food") { const job = active(id); if (!job) return false; job.requestTrip(reason); return true; },
    has: id => store.isOn(id), onRequest: id => !!station(id).batch, canJoin: id => joinable(station(id)),
    canGather(item, registry) { const reg = registry || [...stations.values()].find(s => s.bot?.registry)?.bot.registry; return !!reg && ask(() => catalog.canGather(reg, item), false); },
    async shutdown() { closed = true; await Promise.all([...stations.values()].map(s => { if (s.batch) closeBatch(s, s.batch, { ok: false, message: "TorikBot is shutting down" }); return inTurn(s, () => halt(s)); })); }
  };
}
module.exports = { createService };
