// TorikBot emerald trading plugin. A job for a bot that isn't the storage bot: on a timer
// (or Run now) it takes the trade item out of the supply chests, trades it to the chosen
// type of villager for emeralds until each villager is sold out or the item runs out,
// and puts the emeralds in the chest named "Emeralds" or the storage network's dumpchest.
const store = require("./src/store");
const { runCycle } = require("./src/runner");
const { EMERALD_TRADES, villagerProfession } = require("./src/professions");
const { CONTAINERS } = require("./src/chests");
const lib = require("./src/core-lib");
let stopAll = () => {};
const fenceLib = () => require("./src/core-lib")("trade").fence;
// The route each bot walked (kept across runs), to walk back the same way when there's no path.
const trails = new WeakMap();
const trailOf = bot => trails.get(bot) || trails.set(bot, require("./src/core-lib")("trade").trail.makeTrail(bot)).get(bot);

module.exports = {
  name: "trading",
  description: "Emerald trading: takes the trade item from supply chests, trades it to villagers for emeralds on a timer, stores the emeralds.",
  apiVersion: 1,
  init(ctx) {
    const s = store.create(ctx.db);
    const live = new Map();     // bot id -> mineflayer bot, while connected
    const states = new Map();   // bot id -> { running, cancel, detail, startedAt }
    const st = id => states.get(id) || states.set(id, { running: false, cancel: false, detail: "", startedAt: null }).get(id);
    const info = id => ctx.bots.list().find(b => b.id === id);
    const nameOf = id => info(id)?.name || `bot ${id}`;
    const fail = (status, message) => Object.assign(new Error(message), { status });
    const combat = () => globalThis.TorikBotShared?.combat;
    stopAll = () => { for (const x of states.values()) x.cancel = true; };

    // Walk with the pathfinder inside the walking area (shared: core trade/fence.js walk):
    // retries a path something else stopped, walks back the way it came when there's no path.
    function walkFree(id, bot, goal, ms = 60000, label = "that spot", fence = null, trail = null, say = () => {}) {
      return fenceLib().walk(bot, goal, { ms, label, fence, trail, say, cancelled: () => st(id).cancel, alive: () => live.get(id) === bot });
    }

    // The box this bot's walks stay in (the owner, 2026-12-13: the trading bot walked out of the hall into the wild and died).
    // A bot doing several trades (pumpkins and sticks, each with its own hall) gets one box around all of them.
    function areaFor(bot, cfgs) {
      const c0 = cfgs[0], out = c0.emeraldTarget === "storage" ? s.dumpChestName() : c0.emeraldChestName, me = bot.entity.position;
      const homes = cfgs.map(c => ({ center: c.hallSpot || c.supplyChests[0], radius: c.searchRadius })).filter(h => h.center);
      const home = homes.find(h => Math.hypot(me.x - h.center.x, me.y - h.center.y, me.z - h.center.z) <= h.radius) || homes[0] || null;
      // Storage chests it may take the item (or planks and logs) from, and the drop-off chest, are in the box too (the owner 2026-12-17: a trade with no supply chests, storage only).
      const st = globalThis.TorikBotShared?.storage, net = [];
      const src = name => { try { return (st?.sources?.(name, { plain: true }) || []).map(r => r.chest).filter(Boolean); } catch { return []; } };
      for (const c of cfgs) {
        if (c.useStorage !== false) net.push(...src(c.inputItem));
        if (c.whenOut === "request") net.push(...src(c.inputItem));
        if (c.whenOut === "craft") for (const n of ["oak_planks", "spruce_planks", "birch_planks", "jungle_planks", "acacia_planks", "dark_oak_planks", "mangrove_planks", "cherry_planks", "oak_log", "spruce_log", "birch_log"]) net.push(...src(n));
      }
      if (c0.emeraldTarget === "storage") { try { const d = st?.dropoffChest?.(); if (d) net.push(d); } catch {} }
      return fenceLib().jobFence(bot, { anchors: [...cfgs.flatMap(c => [...c.supplyChests, c.hallSpot, c.emeraldChest]), ...net.slice(0, 64)], extra: s.chestsNamed(out), margin: c0.fenceMargin, home });
    }
    const online = id => !!live.get(id)?.entity && info(id)?.state?.status === "online";
    // The settings each of this bot's trades runs with now.
    function plan(id) {
      const all = s.trades();
      return s.tradesFor(id, online).map(t => ({ ...s.tradeConfig(t.id), otherSupply: all.filter(o => o.id !== t.id).flatMap(o => o.supplyChests) }));
    }


    // The owner (2026-12-14): "outside its walking area ... thousands of blocks from the nearest set spot"
    // right after a (re)connect. The bot was still at 0,0,0: online, but the server hadn't sent
    // where it stands yet. Wait for a real position before checking the walking area.
    const placed = b => { const p = b?.entity?.position; return !!p && [p.x, p.y, p.z].every(Number.isFinite) && !(p.x === 0 && p.y === 0 && p.z === 0); };
    async function waitPlaced(b, ms = 20000) {
      const end = Date.now() + ms;
      while (!placed(b) && Date.now() < end) await new Promise(r => setTimeout(r, 250));
      return placed(b);
    }


    // The owner (2026-12-14): the bot was far outside its walking area, near the
    // world spawn (it died, or the server moved it). Try the home command once per stretch
    // away; the walking area is checked again after it.
    const where = p => `${Math.round(p.x)}, ${Math.round(p.y)}, ${Math.round(p.z)}`;
    async function comeHome(id, bot, say) {
      const x = st(id);
      if (x.homeTried && Date.now() - x.homeTried < 60 * 60000) return false;   // once an hour at most
      x.homeTried = Date.now();
      const cmd = s.homeCommand();
      say(`the bot is at ${where(bot.entity.position)}, away from its walking area (did it die?); trying ${cmd}`, "alert");
      ctx.log("warn", `[${nameOf(id)}] Trading: bot is at ${where(bot.entity.position)}, outside its walking area; trying ${cmd}`);
      try {
        const moved = await require("./src/core-lib")("teleport").teleportStill(bot, cmd, { interrupted: () => x.cancel || live.get(id) !== bot, say });
        if (moved) ctx.log("info", `[${nameOf(id)}] Trading: ${cmd} took the bot to ${where(bot.entity.position)}`);
        return moved;
      } catch { return false; }
    }

    // What this bot's jobs want kept (Drop inventory's job registry; this plugin's own entry names the items of every trade).
    const keptFor = (id, item) => Object.values(globalThis.TorikBotShared?.jobs || {}).some(j => { try { return !!j?.has?.(id) && !!j.keep?.(item); } catch { return false; } });

    // One result for a run of several trades: counts added up, each trade's message and problems labelled.
    function combine(parts) {
      const out = { finished: Date.now(), problems: [], trades: 0, emeralds: 0, villagers: 0, stored: 0, taken: 0, returned: 0, byTrade: parts.map(p => ({ label: p.label, ok: p.ok, message: p.message })) };
      for (const p of parts) {
        for (const k of ["trades", "emeralds", "villagers", "stored", "taken", "returned"]) out[k] += Number(p[k]) || 0;
        for (const q of p.problems || []) out.problems.push(`${p.label}: ${q}`);
      }
      out.message = parts.map(p => `${p.label}: ${p.message}`).join(" · ");
      return out;
    }

    async function run(id, reason) {
      const bot = live.get(id), x = st(id);
      if (!bot?.entity) throw fail(409, "That bot is not in the world right now");
      if (id === ctx.bots.storageBotId()) throw fail(409, "The storage bot can't trade while it handles storage. Use another bot.");
      ctx.bots.mainStorageOnly?.(id);
      if (x.running) throw fail(409, "That bot is already trading");
      const other = s.otherJob(id);
      if (other) throw fail(409, `That bot's job is ${other}. Stop it first.`);
      x.running = true; x.cancel = false; x.startedAt = Date.now(); x.detail = "starting";
      const cfg = s.config();
      const say = (text, kind = "info") => { x.detail = text; ctx.bots.notify(id, `Trading: ${text}`, kind); };
      const check = () => {
        if (x.cancel) throw Object.assign(new Error("Stopped"), { name: "CancelledError" });
        if (live.get(id) !== bot || !bot.entity) throw new Error("Bot disconnected");
        // 2026-12-21: a librarian died in the hall and its run went on from /spawn. Stop.
        if (x.died) throw new Error("the bot died; this run stops (it goes home after respawning)");
        if (combat()?.isEscaping?.(id)) throw new Error("Combat & safety is escaping from a player");
      };
      if (!(await waitPlaced(bot))) {
        x.running = false;
        throw fail(409, "The server hasn't sent where the bot stands yet (it just joined). Try again in a moment.");
      }
      const cfgs = plan(id);
      if (!cfgs.length) {
        x.running = false;
        const msg = "Not started: helper bots have taken every trade this bot would do";
        s.setLast(id, { ok: false, finished: Date.now(), message: msg });
        if (s.bots()[id]) s.setNext(id, Date.now() + 5 * 60000);
        say(msg, "info");
        throw fail(409, msg);
      }
      let area = areaFor(bot, cfgs);
      // 1.4.9: right after joining, the bot stands at a placeholder spot (1, -14, 1) until the
      // server sends where it really is; give that up to 10 s before calling it lost. After
      // /home, check again for 10 s whatever teleportStill said (it was refused with the bot
      // already home: "thousands of blocks from the nearest set spot").
      const settle = async () => { for (let i = 0; i < 20; i++) { area = areaFor(bot, cfgs); if (!area.outside) return; await new Promise(r => setTimeout(r, 500)); } };
      if (area.outside) await settle();
      if (area.outside && reason !== "scan") { await comeHome(id, bot, say); await settle(); }
      const fence = area.fence, outside = area.outside && `${area.outside} (the bot is at ${where(bot.entity.position)})`;
      if (outside) {
        x.running = false;
        if (reason !== "scan") s.setLast(id, { ok: false, finished: Date.now(), message: `Not started: ${outside}` });
        if (reason !== "scan" && s.bots()[id]) s.setNext(id, Date.now() + 5 * 60000);   // try again in 5 minutes
        say(`not started: ${outside}`, "alert");
        // Once per stretch away (the owner: the same error 33 times); then quietly every 5 minutes.
        if (!x.awayLogged) ctx.log("error", `[${nameOf(id)}] Trading not started: ${outside}`);
        x.awayLogged = true;
        throw fail(409, `Not started: ${outside}`);
      }
      const trail = trailOf(bot);
      if (fence) ctx.log("info", `[${nameOf(id)}] Trading: walks stay inside ${fence.describe()}`);
      say(`${reason}: ${cfgs.map(c => `trading ${c.inputItem} with ${c.profession} villagers`).join(", then ")}`);
      ctx.log("info", `[${nameOf(id)}] Trading run started (${reason}; ${cfgs.map(c => c.label).join(", ")})`);
      x.awayLogged = false; x.homeTried = 0;
      x.died = false;
      const onDeath = () => { x.died = true; };
      bot.on("death", onDeath);
      try {
        // Each trade in turn (the owner 2026-12-17: pumpkins and sticks, each with its own chests and hall).
        const parts = [];
        for (const c of cfgs) {
          check();
          const sayT = cfgs.length > 1 ? (t, k) => say(`${c.label}: ${t}`, k) : say;
          x.trade = c.label;
          try {
            const r = await fenceLib().fenced(bot, fence, () => runCycle({ bot, cfg: c, storage: globalThis.TorikBotShared?.storage || null, crafting: globalThis.TorikBotShared?.crafting || null, goals: ctx.bot.goals, walk: (goal, label, ms) => walkFree(id, bot, goal, ms, label, fence, trail, sayT), fence, say: sayT, check, store: s, keep: i => keptFor(id, i), crafts: cfgs.some(t => t.whenOut === "craft" && t.inputItem === "stick") }));
            parts.push({ label: c.label, ok: true, ...r });
          } catch (e) {
            if (e?.name === "CancelledError" || cfgs.length === 1) throw e;
            parts.push({ label: c.label, ok: false, message: `failed: ${e.message}`, problems: [e.message] });
            sayT(`failed: ${e.message}`, "alert");
          }
        }
        if (!parts.some(p => p.ok)) throw new Error(parts.map(p => `${p.label}: ${p.message}`).join(" · "));
        const r = parts.length === 1 ? parts[0] : combine(parts);
        x.unfinished = parts.reduce((n, p) => n + (Number(p.unfinished) || 0), 0);
        s.setLast(id, { ok: true, ...r });
        say(`done: ${r.message}`, r.problems.length ? "alert" : "info");
        ctx.log(r.problems.length ? "warn" : "info", `[${nameOf(id)}] Trading: ${r.message}${r.problems.length ? ` (problems: ${r.problems.slice(0, 3).join("; ")})` : ""}`);
        return r;
      } catch (e) {
        const stopped = e?.name === "CancelledError";
        s.setLast(id, { ok: false, stopped, finished: Date.now(), message: stopped ? "Stopped from the dashboard" : e.message });
        say(stopped ? "stopped" : `failed: ${e.message}`, stopped ? "info" : "alert");
        ctx.log(stopped ? "info" : "warn", `[${nameOf(id)}] Trading ${stopped ? "stopped" : `failed: ${e.message}`}`);
        if (!stopped) throw e;
        return null;
      } finally {
        bot.removeListener("death", onDeath);
        x.running = false; x.cancel = false; x.trade = null;
        try { bot.pathfinder?.setGoal(null); bot.clearControlStates?.(); } catch {}
        // A round that ran out with villagers left comes back sooner to finish them (the owner 2026-12-17).
        const soon = x.unfinished && cfg.cycleMinutes > 10 ? 10 : cfg.cycleMinutes;
        if (s.bots()[id]) s.setNext(id, soon > 0 ? Date.now() + soon * 60000 : Infinity);
        x.unfinished = 0;
      }
    }

    // The timer: every 5 s, start a run on job bots whose next run is due.
    ctx.schedule.every(5000, () => {
      const cfg = s.config();
      for (const [key, j] of Object.entries(s.bots())) {
        const id = Number(key), bot = live.get(id);
        if (!bot?.entity || !placed(bot) || st(id).running || info(id)?.state?.status !== "online") continue;
        if (cfg.cycleMinutes <= 0 && j.nextAt !== 0) continue;
        if (Date.now() < (j.nextAt || 0)) continue;
        if (combat()?.isFighting?.(id) || combat()?.isEscaping?.(id)) continue;
        run(id, j.nextAt ? "timer" : "job started").catch(() => {});
      }
    });

    function setJob(id, on) {
      if (!info(id)) throw fail(404, "No such bot");
      if (on) {
        if (id === ctx.bots.storageBotId()) throw fail(409, "The storage bot can't trade while it handles storage. Use another bot, or make a different bot the storage bot.");
        ctx.bots.mainStorageOnly?.(id);
        const other = s.otherJob(id);
        if (other) throw fail(409, `That bot's job is ${other}. Stop it first.`);
      }
      s.setBot(id, !!on);
      if (on) s.setNext(id, 0);              // first run right away
      else if (st(id).running) st(id).cancel = true;
      ctx.bots.rolesChanged?.();
      ctx.log("info", `[${nameOf(id)}] Trading job ${on ? "started" : "stopped"} from the dashboard`);
      ctx.bots.notify(id, `Trading job ${on ? "on: first run now, then every " + s.config().cycleMinutes + " minutes" : "off"}`, "info");
    }

    ctx.bots.addRole?.(b => s.bots()[b.id] ? "trading" : null);
    ctx.bots.addStorageBotVeto((from, to) => s.bots()[to] ? "That bot has the Trading job. Stop it first (Trading page)." : null);
    const shared = globalThis.TorikBotShared = globalThis.TorikBotShared || {};
    shared.trading = { isTrading: id => !!st(id).running, hasJob: id => !!s.bots()[id],
      // What it sells to villagers for emeralds: other plugins never buy these things for that (Crafting 1.9.0).
      items: () => Object.keys(s.bots()).length ? [...new Set(s.trades().map(t => t.inputItem))] : [] };
    // Drop inventory's job registry: the bot shows "Emerald trading" as its job, other job
    // plugins refuse it, and Send home / Dump all bots don't pull it away mid-run (each run
    // already puts its emeralds away). Between runs a dump keeps the trade item.
    shared.jobs = shared.jobs || {};
    shared.jobs.trading = {
      label: "Emerald trading",
      has: id => !!s.bots()[id] || !!st(id).running,
      requestTrip: id => !!st(id).running,
      dumpTrip: id => st(id).running ? Promise.resolve({ ok: true, message: "in the middle of a trading run; it puts its emeralds away itself" }) : null,
      keep: item => s.trades().some(t => t.inputItem === item.name)
    };

    ctx.bots.onConnect((bot, b) => {
      live.set(b.id, bot);
      if (s.bots()[b.id]) trailOf(bot);   // start remembering the route it walks
      bot.once("end", () => { if (live.get(b.id) === bot) { live.delete(b.id); if (st(b.id).running) st(b.id).cancel = true; } });
    });

    const view = () => {
      const jobs = s.bots(), last = s.lastRuns();
      return {
        config: s.config(), trades: EMERALD_TRADES, dumpChestName: s.dumpChestName(),
        tradeList: s.trades().map(t => ({ ...t, label: store.tradeLabel(t) })),
        bots: ctx.bots.list().map(b => {
          const bot = live.get(b.id), x = st(b.id), j = jobs[b.id];
          return { id: b.id, name: b.name, storageBot: b.storageBot, status: b.state?.status || "offline", inWorld: !!bot?.entity,
            job: !!j, otherJob: s.otherJob(b.id), running: x.running, detail: x.detail, startedAt: x.startedAt,
            does: j ? (Array.isArray(j.trades) ? j.trades : null) : null, doing: j ? s.tradesFor(b.id, online).map(t => store.tradeLabel(t)) : [],
            nextAt: j && Number.isFinite(j.nextAt) ? j.nextAt : null, last: last[b.id] || null,
            carrying: bot?.entity ? bot.inventory.items().filter(i => i.name === "emerald" || s.trades().some(t => t.inputItem === i.name)).reduce((m, i) => (m[i.name] = (m[i.name] || 0) + i.count, m), {}) : null };
        })
      };
    };
    const send = fn => (req, res) => { try { res.json({ ...(fn(req) || {}), ...view() }); } catch (e) { res.status(e.status || 400).json({ error: e.message }); } };
    ctx.http.get("/trading", (req, res) => res.json(view()));
    ctx.http.put("/trading/config", send(req => { s.setConfig(req.body || {}); }));
    ctx.http.post("/trading/:id/job", send(req => { setJob(Number(req.params.id), !!req.body?.on); }));
    // More trades (sticks next to pumpkins), and which trades each bot does.
    ctx.http.post("/trading/trades", send(req => { const t = s.addTrade(req.body || {}); return { message: "Trade added", added: t.id }; }));
    ctx.http.post("/trading/trades/:tid/remove", send(req => { s.removeTrade(req.params.tid); return { message: "Trade removed" }; }));
    ctx.http.post("/trading/:id/trades", send(req => {
      const id = Number(req.params.id); if (!info(id)) throw fail(404, "No such bot");
      if (!s.bots()[id]) setJob(id, true);
      s.setBotTrades(id, Array.isArray(req.body?.trades) ? req.body.trades : null);
      return { message: "Saved" };
    }));
    ctx.http.post("/trading/:id/run", send(req => {
      const id = Number(req.params.id);
      if (!live.get(id)?.entity) throw fail(409, "That bot is not in the world right now");
      if (st(id).running) throw fail(409, "That bot is already trading");
      run(id, "Run now").catch(() => {});
      return { message: "Trading run started" };
    }));
    ctx.http.post("/trading/:id/stop", send(req => {
      const id = Number(req.params.id);
      if (!st(id).running) throw fail(409, "That bot isn't trading right now");
      st(id).cancel = true; try { live.get(id)?.pathfinder?.setGoal(null); } catch {}
      return { message: "Stopping" };
    }));
    // Where the bot is, the containers around it and the villagers it can see: helpers for
    // filling in supply chests, the emerald chest and the hall spot.
    ctx.http.get("/trading/:id/nearby", (req, res) => {
      const bot = live.get(Number(req.params.id));
      if (!bot?.entity) return res.status(409).json({ error: "That bot isn't in game" });
      const me = bot.entity.position, p = me.floored();
      const ids = CONTAINERS.map(n => bot.registry?.blocksByName?.[n]?.id).filter(v => v != null);
      // A double chest is listed once (its nearest half), with its other half alongside.
      const seen = new Set(), { halves } = lib("open");
      const containers = (ids.length ? lib("finder").findBlocks(bot, { matching: ids, point: me, maxDistance: 16, count: 300, budgetMs: 300 }) : [])
        .sort((a, b) => a.distanceTo(me) - b.distanceTo(me))
        .filter(q => !seen.has(q.toString()))
        .map(q => {
          const parts = halves(bot, q); parts.forEach(b => seen.add(b.position.toString())); seen.add(q.toString());
          const other = parts.find(b => !b.position.equals(q))?.position;
          return { x: q.x, y: q.y, z: q.z, block: bot.blockAt(q)?.name, double: !!other, other: other ? { x: other.x, y: other.y, z: other.z } : null, distance: Math.round(q.distanceTo(me) * 10) / 10 };
        });
      // Vanilla villagers by type, plus RealisticVillagers' fake-player villagers (type hidden).
      const vill = require("./src/core-lib")("trade").villagers.findVillagers(bot, { center: me, radius: 48 })
        .map(v => ({ profession: v.kind === "realistic" ? "RealisticVillagers (type hidden)" : v.profession || "unknown" }));
      const counts = vill.reduce((m, v) => (m[v.profession] = (m[v.profession] || 0) + 1, m), {});
      res.json({ position: { x: p.x, y: p.y, z: p.z }, containers, villagers: counts });
    });
  },
  shutdown() { stopAll(); }
};
