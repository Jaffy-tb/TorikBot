// TorikBot farming plugin. A bot farms an area between two corners: it breaks only ripe
// crops (wheat, carrots, potatoes, beetroot, nether wart, sugar cane, cactus, bamboo,
// melons, pumpkins, cocoa, sweet and glow berries), plants the seeds from the harvest back,
// and takes the rest to the storage network (Drop inventory's dumpchest) or to farm chests.
// Each crop can have a stock target: at the target it is left standing until the stock drops.
// Farms hold their own settings; a bot added to a farm uses that farm's settings, and the
// bots on one farm split it into strips. Uses Drop inventory (home trips) and storage
// (stock counts) through TorikBotShared; no core change.
const store = require("./src/store");
const crops = require("./src/crops");
const { createRunner } = require("./src/runner");
const clock = require("./src/clock");
const baseFarms = require("./src/base-farms");
let stopAll = () => {}, unhook = () => {};

// The fields in the base of a crew on its own: the crew looks after them by itself (src/base-farms.js).
function crewFields(ctx, { s, live, info, online, shared, each = () => {} }) {
  const has = (fn, id) => { try { return !!fn?.(id); } catch { return false; } };
  const bases = baseFarms.create({ shared: () => shared, live: id => online(id)() ? live.get(id) : null, on: () => s.bases(), nameOf: id => info(id)?.name || `bot ${id}`, log: (l, t) => ctx.log(l, t),
    finder: bot => { const F = require("./src/core-lib")("finder"); return Object.assign(o => F.findBlocks(bot, o), { get lastTruncated() { return F.findBlocks.lastTruncated; } }); },
    busy: id => !!s.bots()[id] || ctx.bots.isStorageBot?.(id) || has(shared.controller?.busy, id) || ["isHiding", "isFleeing", "isEscaping", "isRegearing"].some(k => has(shared.combat?.[k], id)) || Object.entries(shared.jobs || {}).some(([n, j]) => !["farming", "building"].includes(n) && has(j?.has, id)),
    runner: ({ id, ...job }) => createRunner({ ...job, id, online: online(id), goals: ctx.bot.goals, notify: (text, kind) => ctx.bots.notify(id, text, kind), log: (level, msg) => ctx.log(level, `[${info(id)?.name || id}] ${msg}`) }) });
  ctx.schedule?.every?.(30000, () => { try { bases.check(); } catch (e) { ctx.log("warn", `Farming: the fields of a crew: ${e.message}`); } each(bases); });
  return bases;
}
// How the page shows them: by name, not by number.
const shown = (bases, info) => bases.view().map(f => ({ ...f, by: f.by == null ? null : info(f.by)?.name || `bot ${f.by}` }));

module.exports = {
  name: "farming",
  description: "Crop farming: harvest ripe crops between two corners, replant, keep stock targets, deliver to storage or farm chests.",
  apiVersion: 1,
  init(ctx) {
    const s = store.create(ctx.db);
    const live = new Map(), runners = new Map();
    let endShifts = () => {}; stopAll = () => { endShifts(); for (const r of runners.values()) r.stop(); runners.clear(); };
    const info = id => ctx.bots.list().find(b => b.id === id);
    const online = id => () => info(id)?.state?.status === "online" && !!live.get(id)?.entity;
    const fail = (status, msg) => Object.assign(new Error(msg), { status });
    const shared = globalThis.TorikBotShared = globalThis.TorikBotShared || {};

    // Bots on the same farm split it: strip `index` of `count`, by bot id.
    const slice = id => () => {
      const fid = s.bots()[id], on = Object.entries(s.bots()).filter(([, f]) => f === fid).map(([b]) => Number(b)).sort((a, b) => a - b);
      return { index: Math.max(0, on.indexOf(id)), count: Math.max(1, on.length) };
    };

    const bases = crewFields(ctx, { s, live, info, online, shared });
    endShifts = bases.stop;
    // Those of crews that run in a thread of their own (tend(ctx) below), for the page.
    const far = new Map(); ctx.threads?.on?.("fields", x => { far.set(x.of, { at: Date.now(), fields: x.fields || [] }); });
    const farFields = () => [...far.values()].filter(x => Date.now() - x.at < 90000).flatMap(x => x.fields);

    const paused = new Set();
    function startRunner(id) {
      runners.get(id)?.stop(); runners.delete(id);
      const bot = live.get(id);
      if (!bot || !s.bots()[id] || paused.has(id)) return;
      const name = info(id)?.name || `bot ${id}`;
      const r = createRunner({ bot, id, farm: () => s.farm(s.bots()[id]), slice: slice(id), online: online(id), goals: ctx.bot.goals,
        chestCounts: s.chestCounts, saveChestCount: s.setChestCount,
        clock: () => clock.read(id),
        notify: (text, kind) => ctx.bots.notify(id, text, kind),
        log: (level, msg) => ctx.log(level, `[${name}] ${msg}`) });
      runners.set(id, r);
      r.start();
    }

    ctx.bots.onConnect((bot, b) => {
      live.set(b.id, bot);
      clock.watch(b.id, bot);   // 1.1.3: every bot's clock, so each can be checked against the others
      bot.once("end", () => {
        if (live.get(b.id) !== bot) return;
        live.delete(b.id);
        runners.get(b.id)?.stop(); runners.delete(b.id); bases.gone(b.id);
      });
      if (s.bots()[b.id]) startRunner(b.id);
    });

    // Farm chest counts stay right when any bot opens one (core's container watch).
    try {
      const hub = ctx.lib?.containers || globalThis.TorikBotLib?.containers;
      if (hub?.on) unhook = hub.on("closed", e => {
        const k = crops.key(e.pos);
        if (!s.farms().some(f => f.chests.some(c => crops.key(c) === k))) return;
        const counts = {}; for (const it of e.items || []) counts[it.name] = (counts[it.name] || 0) + it.count;
        s.setChestCount(k, counts);
      });
    } catch {}

    // A job other plugins know about: the controller and Auto eat pause and resume it, Combat
    // pauses it to hide, Drop inventory's "Send home & dump" / "Dump all bots" ask it to deliver.
    shared.jobs = shared.jobs || {};
    shared.jobs.farming = {
      label: "Farming", kind: "ongoing",
      has: id => !!s.bots()[id] || bases.has(id),
      pause: async id => { if (bases.has(id)) return bases.pause(id); paused.add(id); const r = runners.get(id); if (r) { r.stop(); runners.delete(id); await new Promise(res => setTimeout(res, 1000)); } },
      resume: id => { if (bases.has(id)) return bases.resume(id); paused.delete(id); if (s.bots()[id]) startRunner(id); },   // it walks or teleports back to the farm itself
      requestTrip: id => { const r = runners.get(id); if (!r) return false; r.requestTrip(); return true; },
      dumpTrip: (id, reason) => { const r = runners.get(id); return r ? r.requestTrip(reason) : null; },
      // Night, nothing ripe and full stocks are no fault; a field it can't get at is.
      progress: id => { const r = runners.get(id)?.state || bases.viewOf(id); return r ? { n: r.harvested + r.planted + r.picked + r.delivered, on: !(["night", "stocked"].includes(r.status) || r.status === "waiting" && !/couldn't reach/.test(r.detail)), doing: r.detail || r.status } : null; },
      // Plain Drop inventory trips leave seeds with a farmer, so it can replant.
      keep: (item, id) => { const f = s.farm(s.bots()[id]); return !!f && Object.entries(f.crops).some(([n, c]) => c.on && crops.CROPS[n].seed === item.name && crops.CROPS[n].item !== item.name); }
    };
    shared.farming = { bases: () => bases.view(), grows: build => bases.grows(build), tends: () => bases.tends(), isFarming: id => !!s.bots()[id] || bases.has(id), crops: () => crops.CROPS };

    ctx.bots.addRole?.(b => s.bots()[b.id] ? "farming" : null);
    ctx.bots.addStorageBotVeto?.((from, to) => s.bots()[to] ? "That bot is farming. Stop farming on it first (Farming page)." : null);

    function start(id, farmId) {
      const b = info(id);
      if (!b) throw fail(404, "No such bot");
      const f = s.farm(farmId);
      if (!f) throw fail(404, "No such farm");
      if (id === ctx.bots.storageBotId()) throw fail(409, "The storage bot can't farm while it handles storage. Use another bot.");
      ctx.bots.mainStorageOnly?.(id);
      const other = s.otherJob(id);
      if (other) throw fail(409, /[.]$/.test(other) ? other : `That bot is ${other}. Stop ${other} on it first.`);
      const why = store.missing(f);
      if (why) throw fail(400, why);
      const was = s.bots()[id];
      s.setBot(id, f.id);
      ctx.bots.rolesChanged?.();
      ctx.log("info", `[${b.name}] Farming ${was ? "moved to" : "started on"} ${f.name} from the dashboard`);
      // The other bots on this farm re-split it.
      for (const [bid, fid] of Object.entries(s.bots())) if (fid === f.id && Number(bid) !== id && runners.has(Number(bid))) ctx.bots.notify(Number(bid), `Farming: ${b.name} joined ${f.name}; the farm is split between ${Object.values(s.bots()).filter(x => x === f.id).length} bots now`, "info");
      if (shared.controller?.hold?.(id, "farming")) { paused.add(id); ctx.bots.notify(id, "Farming: starts when the current request is done", "info"); }
      else { startRunner(id); ctx.bots.notify(id, `Farming started on ${f.name}`, "info"); }
    }
    function stop(id) {
      const b = info(id);
      if (!b) throw fail(404, "No such bot");
      s.setBot(id, null);
      ctx.bots.rolesChanged?.();
      paused.delete(id); runners.get(id)?.stop(); runners.delete(id);
      ctx.log("info", `[${b.name}] Farming stopped from the dashboard`);
      ctx.bots.notify(id, "Farming stopped", "info");
    }

    const pos = bot => bot?.entity ? (p => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }))(bot.entity.position) : null;
    function stockView(f) {
      const out = {}, counts = s.chestCounts();
      for (const [n, c] of Object.entries(crops.CROPS)) {
        let n2 = null;
        if (f.destination === "storage") { try { n2 = shared.storage?.totals ? shared.storage.totals(c.item) : null; } catch {} }
        else n2 = f.chests.reduce((t, ch) => t + (counts[crops.key(ch)]?.[c.item] || 0), 0);
        out[n] = n2;
      }
      return out;
    }
    const view = () => ({
      crops: Object.fromEntries(Object.entries(crops.CROPS).map(([n, c]) => [n, { label: c.label, item: c.item, seed: c.seed || null, kind: c.kind }])),
      defaults: store.FARM_DEFAULTS, bases: { on: s.bases(), fields: [...shown(bases, info), ...farFields()] },
      plugins: { inventoryDrop: !!shared.homeDump?.run, dropWithCrops: !!shared.homeDump?.supportsDump, storage: !!shared.storage?.totals },
      farms: s.farms().map(f => ({ ...f, missing: store.missing(f), stock: stockView(f), bots: Object.entries(s.bots()).filter(([, x]) => x === f.id).map(([b]) => Number(b)) })),
      bots: ctx.bots.list().map(b => {
        const r = runners.get(b.id), fid = s.bots()[b.id] || null;
        return { id: b.id, name: b.name, storageBot: b.storageBot, status: b.state?.status || "offline", farm: fid,
          otherJob: fid ? null : s.otherJob(b.id), paused: paused.has(b.id), work: r ? r.view() : null, position: pos(live.get(b.id)),
          empty: live.get(b.id)?.inventory?.emptySlotCount?.() ?? null };
      })
    });
    const handle = fn => (req, res) => { try { const out = fn(req); res.json({ ...view(), ...(out && typeof out === "object" ? { result: out } : {}) }); } catch (e) { res.status(e.status || 500).json({ error: e.message }); } };
    const botOf = req => { const id = Number(req.body?.bot ?? req.params.id), bot = live.get(id); if (!bot?.entity) throw fail(409, "That bot isn't in game"); return bot; };

    ctx.http.get("/farming", (req, res) => res.json(view()));
    // 1.1.3: every bot's game clock (from the server's packets), mineflayer's count beside it.
    ctx.http.get("/farming/clock", (req, res) => res.json([...live.keys()].filter(id => info(id)).map(id => ({ id, name: info(id)?.name || null, dimension: live.get(id)?.game?.dimension || null, ...clock.read(id) }))));
    ctx.http.put("/farming/bases", handle(req => { s.setBases(!!req.body?.on); if (!s.bases()) bases.stop(); }));
    ctx.http.post("/farming/farms", handle(req => s.addFarm(req.body || {})));
    ctx.http.put("/farming/farms/:fid", handle(req => { if (!s.farm(req.params.fid)) throw fail(404, "No such farm"); s.setFarm(req.params.fid, req.body || {}); }));
    ctx.http.delete("/farming/farms/:fid", handle(req => s.removeFarm(req.params.fid)));
    // "Set corner here": the block under the chosen bot's feet.
    ctx.http.post("/farming/farms/:fid/corner/:n", handle(req => {
      const n = Number(req.params.n); if (![1, 2].includes(n)) throw fail(400, "Corner is 1 or 2");
      const p = botOf(req).entity.position;
      s.setFarm(req.params.fid, { [`corner${n}`]: { x: p.x, y: Math.floor(p.y + 0.1) - 1, z: p.z } });
    }));
    // "Night safe spot is where the bot stands" (1.1.0): the block its feet are in, outside the farm.
    ctx.http.post("/farming/farms/:fid/safe-here", handle(req => {
      const f = s.farm(req.params.fid); if (!f) throw fail(404, "No such farm");
      const p = botOf(req).entity.position, spot = { x: Math.floor(p.x), y: Math.floor(p.y + 0.1), z: Math.floor(p.z) };
      if (f.corner1 && f.corner2) {
        const a = crops.box(f.corner1, f.corner2);
        if (spot.x >= a.lo.x - 2 && spot.x <= a.hi.x + 2 && spot.z >= a.lo.z - 2 && spot.z <= a.hi.z + 2 && spot.y >= a.lo.y - 3 && spot.y <= a.hi.y + 6) throw fail(409, "That spot is in (or right next to) the farm. Stand the bot somewhere safe outside it.");
      }
      s.setFarm(f.id, { safeSpot: spot });
    }));
    // "Add the chest the bot is looking at" (within 5 blocks).
    ctx.http.post("/farming/farms/:fid/chest-here", handle(req => {
      const f = s.farm(req.params.fid); if (!f) throw fail(404, "No such farm");
      const b = botOf(req).blockAtCursor?.(5);
      if (!b || !/chest|barrel|shulker_box/.test(b.name)) throw fail(409, "The bot isn't looking at a chest or barrel within 5 blocks. Turn it toward the chest first (Bot Control), or type the spot.");
      s.setFarm(f.id, { chests: [...f.chests, b.position] });
    }));
    ctx.http.post("/farming/:id/start", handle(req => start(Number(req.params.id), req.body?.farm)));
    ctx.http.post("/farming/:id/stop", handle(req => stop(Number(req.params.id))));
    ctx.http.post("/farming/:id/deliver", handle(req => {
      const r = runners.get(Number(req.params.id));
      if (!r) throw fail(409, "That bot isn't farming right now");
      r.requestTrip("you asked it to");
    }));
  },
  // In a thread with the bots of a base with its own storage (core/src/threads/group.js) the farms of the Farming page aren't
  // worked, those are the main program's. But the crew there has to harvest its own fields: without this nobody did.
  tend(ctx) {
    const s = store.create(ctx.db), live = new Map(), shared = globalThis.TorikBotShared = globalThis.TorikBotShared || {}, info = id => ctx.bots.list().find(b => b.id === id), online = id => () => info(id)?.state?.status === "online" && !!live.get(id)?.entity;
    const bases = crewFields(ctx, { s, live, info, online, shared,
      each: b => { if (!s.bases()) b.stop(); ctx.threads?.tell?.("fields", { of: process.pid + ":" + require("worker_threads").threadId, fields: shown(b, info) }); } });
    stopAll = bases.stop; ctx.bots.onConnect((bot, b) => { live.set(b.id, bot); clock.watch(b.id, bot); bot.once("end", () => { if (live.get(b.id) === bot) { live.delete(b.id); bases.gone(b.id); } }); });
    shared.jobs = shared.jobs || {}; shared.jobs.farming = { label: "Farming", kind: "ongoing", has: id => bases.has(id), pause: async id => bases.pause(id), resume: id => bases.resume(id), requestTrip: () => false, dumpTrip: () => null, keep: () => false };
    shared.farming = { bases: () => bases.view(), grows: build => bases.grows(build), tends: () => bases.tends(), isFarming: id => bases.has(id), crops: () => crops.CROPS };
  },
  shutdown() { stopAll(); try { unhook(); } catch {} }
};
