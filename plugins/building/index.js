// TorikBot base building plugin. Bots build a base from start to finish: rooms picked from a list
// and joined by closed tunnels, or a schematic (.litematic, .schem, .nbt). Everything is planned so
// that normal mobs can't spawn in it. Any number of bots work on one build together: they share one
// plan, take materials from storage, ask Crafting, the Controller and Gathering for what is missing,
// and take their helper blocks away again. A build holds all its settings; a bot added to it uses them.
const store = require("./src/store");
const planner = require("./src/planner");
const files = require("./src/files");
const world = require("./src/world");
const { ROOMS } = require("./src/rooms");
const { facts } = require("./src/blocks");
const { createProject } = require("./src/project");
const { createRunner } = require("./src/runner");
const { createSupplies } = require("./src/supplies");
const { createLending } = require("./src/lending");
const zones = require("./src/zones");
const spawn = require("./src/spawn");
const fail = (status, msg) => Object.assign(new Error(msg), { status });
let stopAll = () => {};

module.exports = {
  name: "building",
  description: "Base building: bots build spawnproof bases together, from ready-made rooms or a schematic, and fetch the materials themselves.",
  apiVersion: 1,
  init(ctx) {
    const s = store.create(ctx.db), live = new Map(), runners = new Map(), paused = new Set(), sites = new Map();   // sites: build id -> { project, team, supplies }
    const shared = globalThis.TorikBotShared = globalThis.TorikBotShared || {}, info = id => ctx.bots.list().find(b => b.id === id);
    const registry = () => [...live.values()].find(b => b.registry?.blocksArray)?.registry || (registry.own = registry.own || require("prismarine-registry")("26.1"));
    const halt = id => { const r = runners.get(id); runners.delete(id); r?.stop(); return !!r; };
    const botsOf = bid => Object.entries(s.bots()).filter(([, b]) => b === bid).map(([id]) => Number(id));
    stopAll = () => { for (const id of [...runners.keys()]) halt(id); };

    // ---- Plans
    const plans = new Map();   // build id -> the finished plan
    function planOf(b) { if (!plans.has(b.id)) { const p = s.plan(b.id, "final"); if (p) plans.set(b.id, p); } return plans.get(b.id) || null; }
    function draw(b) {
      const reg = registry(); let bp = null;
      if (b.kind === "rooms") { if (b.plan.rooms?.length) bp = planner.build(b.plan, reg).rotated(b.turn); }
      else {
        const src = s.plan(b.id, "source"); if (!src) throw fail(404, "That build has lost its file. Add it again.");
        bp = src.rotated(b.turn);
        const f = facts(reg), way = { blocks: false, light: true, minLight: 1 };
        if (b.kind === "file") bp.report = b.proofFile ? spawn.proof(bp, f, { ...way, minLight: 1, lamp: "torch", ceiling: null, slab: null, floors: false }) : { ...spawn.check(bp, f, way), lights: 0, capped: 0, off: true };
      }
      plans.delete(b.id); sites.delete(b.id);
      if (bp) { s.savePlan(b.id, "final", bp); plans.set(b.id, bp); } else s.dropPlan(b.id, "final");
      return bp;
    }
    const originOf = (b, bp) => bp.entrance ? { x: b.at.x - bp.entrance.x, y: b.at.y - bp.entrance.y, z: b.at.z - bp.entrance.z } : { ...b.at };
    function siteOf(b) {
      if (sites.has(b.id)) return sites.get(b.id);
      const bp = planOf(b); if (!bp || !b.at) return null;
      let timer = null;
      const project = createProject({ id: b.id, name: b.name, bp, origin: originOf(b, bp), clear: b.clear && b.kind !== "proof", crops: !!b.crops, temps: s.temps(b.id), registry: registry(),
        onTemps: l => { site.temps = l; if (!timer) timer = setTimeout(() => { timer = null; s.setTemps(b.id, site.temps); }, 1000); timer?.unref?.(); } });
      const site = { project, temps: s.temps(b.id), supplies: suppliesOf(b.id), team: { carrying: new Map(), sites: new Map(), planning: new Set(), away: new Map(), tried: new Map(), holes: new Map(), paths: new Map(), tidy: new Map(), blind: { ok: 0, bad: 0 }, leftover: 0, size: () => Math.max(1, botsOf(b.id).filter(id => runners.has(id)).length) } };
      sites.set(b.id, site); return site;
    }
    const suppliesOf = bid => createSupplies({ registry: registry(), log: ctx.log, useBooks: () => !!s.build(bid)?.useBooks });
    // Farms and protected areas the build would reach into: bots don't work there.
    const boxOf = b => { const bp = planOf(b); if (!bp || !b.at) return null; const o = originOf(b, bp); return { x1: o.x, y1: o.y, z1: o.z, x2: o.x + bp.sx - 1, y2: o.y + bp.sy - 1, z2: o.z + bp.sz - 1 }; };
    const areaCache = { at: 0, list: [] }, areas = () => { if (Date.now() - areaCache.at > 3000) { areaCache.list = zones.areas(ctx.db); areaCache.at = Date.now(); } return areaCache.list; };
    function closed(b) {
      const box = boxOf(b); if (!box) return null; const hit = zones.overlaps(areas(), box, b.kind === "proof"); if (!hit.length) return null;
      return `This build reaches into ${[...new Set(hit.map(a => a.name))].slice(0, 4).join(", ")}, where bots may not dig or place. Move the build${b.kind === "proof" ? "" : ` at least ${zones.MARGIN + 1} blocks away from it`}.`;
    }
    // Is storage close enough to walk between it and the build?
    function storageClose(b) {
      const box = boxOf(b), max = (s.build(b.id) || b).walkMax; if (!box) return false;
      try { return ctx.db.prepare("SELECT x,y,z FROM chests WHERE enabled=1").all().some(c => Math.hypot(Math.max(box.x1 - c.x, 0, c.x - box.x2), Math.max(box.y1 - c.y, 0, c.y - box.y2), Math.max(box.z1 - c.z, 0, c.z - box.z2)) <= max); } catch { return false; }
    }
    // Everything stands: look over the real thing once, then let the bots go.
    function finished(b, bot) {
      if (s.build(b.id)?.done) return;
      const site = sites.get(b.id); if (!site) return; const { project } = site;
      let found = null;
      try { const seen = world.read(project.viewOf(bot), project.box, registry()); seen.dark = project.bp.dark; found = { unsafe: spawn.check(seen, project.facts, { blocks: false, light: true, minLight: 1 }).dim.length }; } catch (e) { ctx.log("warn", `Base building: couldn't check the finished build: ${e.message}`); }
      const p = project.progress(), text = `${b.name} is finished: ${p.done} blocks${p.stuck ? `, ${p.stuck} spots left for you to look at` : ""}${site.team.leftover ? `, ${site.team.leftover} helper blocks the bots couldn't reach to take away` : ""}`;
      s.set(b.id, { ...s.build(b.id), done: true, result: { at: Date.now(), done: p.done, stuck: p.stuck, problems: p.problems, unsafe: found?.unsafe ?? null, leftover: site.team.leftover, leftAt: (site.team.left || []).slice(0, 200) } });
      ctx.log("info", `Base building: ${text}`);
      for (const id of botsOf(b.id)) { s.setBot(id, null); ctx.bots.notify(id, `Base building: ${text}`, "info"); setTimeout(() => halt(id), 0); }
      ctx.bots.rolesChanged?.();
    }

    // ---- Bots
    function startRunner(id) {
      halt(id); const bot = live.get(id), bid = s.bots()[id], b = bid && s.build(bid);
      if (!bot || !b || b.done || paused.has(id) || lending.waiting(id) || closed(b)) return;
      let site; try { site = siteOf(b); } catch (e) { ctx.log("error", `Base building: ${e.message}`); return; } if (!site) return;
      const name = info(id)?.name || `bot ${id}`;
      const r = createRunner({ bot, id, name: bot.username || name, project: site.project, team: site.team, supplies: site.supplies, goals: ctx.bot.goals,
        settings: () => { const c = s.build(bid) || b; return { ...c, wall: c.plan?.wall || "cobbled_deepslate", noHelpers: c.kind === "proof" }; },
        online: () => info(id)?.state?.status === "online" && !!live.get(id)?.entity,
        notify: (text, kind) => ctx.bots.notify(id, text, kind), log: (level, msg) => { if (level !== "debug") ctx.log(level, `[${name}] Base building: ${msg}`); }, onDone: () => finished(b, bot), storageClose: () => storageClose(b) });
      runners.set(id, r); r.start();
    }
    // Starts a bot, once its own job waits.
    async function begin(id) { if (await lending.hold(id) && s.bots()[id] && !runners.has(id)) startRunner(id); }
    const lending = createLending({ store: s, shared: () => shared, botOf: id => live.get(id), building: id => !!s.bots()[id], begin: id => { begin(id).catch(e => ctx.log("error", `Base building: ${e.message}`)); }, notify: (id, t, k) => ctx.bots.notify(id, t, k), log: (l, m) => ctx.log(l, `Base building: ${m}`) });
    // Areas can be drawn while bots build: they stop, and go on when the area is gone.
    const shut = new Set();
    ctx.schedule.every(4000, () => {
      for (const b of s.builds()) { if (!botsOf(b.id).length) { shut.delete(b.id); continue; } const why = closed(b); if (why && !shut.has(b.id)) { shut.add(b.id); for (const id of botsOf(b.id)) halt(id); ctx.log("warn", `Base building: ${b.name} stopped. ${why}`); } else if (!why && shut.delete(b.id)) for (const id of botsOf(b.id)) begin(id); }
      lending.tick().catch(e => ctx.log("warn", `Base building: ${e.message}`));
    });
    ctx.bots.onConnect((bot, b) => {
      live.set(b.id, bot);
      bot.once("end", () => { if (live.get(b.id) === bot) { live.delete(b.id); halt(b.id); } });
      begin(b.id).catch(e => ctx.log("error", `Base building: ${e.message}`));
    });
    shared.jobs = shared.jobs || {};
    shared.jobs.building = {
      label: "Base building", kind: "ongoing", has: id => !!s.bots()[id],
      pause: async id => { paused.add(id); if (halt(id)) await new Promise(res => setTimeout(res, 1000)); },
      resume: id => { paused.delete(id); startRunner(id); },
      requestTrip: id => { const r = runners.get(id); if (!r) return false; r.requestTrip(); return true; },
      dumpTrip: (id, reason) => runners.get(id)?.requestTrip(reason) ?? null,
      keep: (item, id) => !!runners.get(id)?.keeps(item),
      // For the Controller: a bot of a build that only waits for materials can go and get what was asked
      // for. One bot of a team stays, to use what comes in.
      gatherHelper: id => { if (!runners.get(id)?.idle() || !runners.get(id).mayLeave() || shared.controller?.pausedJob?.(id)) return false; const team = botsOf(s.bots()[id]), here = team.filter(x => runners.has(x) && runners.get(x).view().status !== "gathering"); return team.length === 1 || here.length > 1; }
    };
    ctx.bots.addRole?.(b => s.bots()[b.id] ? "building" : null);
    ctx.bots.addStorageBotVeto?.((from, to) => s.bots()[to] ? "That bot is building a base. Stop it on the Base building page first." : null);

    const whyNot = id => { const b = info(id); if (!b) return "No such bot"; if (ctx.bots.isStorageBot ? ctx.bots.isStorageBot(id) : id === ctx.bots.storageBotId()) return "it's the storage bot"; return s.bots()[id] ? null : lending.look(id).no || null; };
    const missing = b => !planOf(b) ? "Add at least one room first." : !b.at ? "Set the place first." : null;
    // What the first start asks about: the materials, crops in the way, and areas to stay out of.
    const sign = b => `${planOf(b)?.count()}:${JSON.stringify(b.plan)}:${!!b.useBooks}`;
    function before(b) {
      const bp = planOf(b); if (!bp) throw fail(400, "Add at least one room first."); const site = siteOf(b), sum = new Map();
      if (site?.project.seen()) for (const n of site.project.needs()) sum.set(n.item, (sum.get(n.item) || 0) + n.count); else for (const [k, n] of Object.entries(bp.materials(registry()))) sum.set(k, n);
      const uses = (site?.supplies || suppliesOf(b.id)).preview([...sum].map(([item, count]) => ({ item, count })));
      // Crops, as far as the bots in the game can see them now.
      const crops = new Map(), P = site?.project, eyes = P ? [...live.values()].filter(x => x.entity).map(x => P.viewOf(x)) : []; let hidden = 0;
      if (P && b.kind !== "proof") for (const i of P.cells) { const p = P.pos(i), at = eyes.find(e => e(...p)); if (!at) { hidden++; continue; } const d = P.cropAt(at, ...p); if (d) crops.set(d.name, (crops.get(d.name) || 0) + 1); }
      return { uses, useBooks: !!b.useBooks, crops: [...crops].map(([item, count]) => ({ item, count })), digCrops: !!b.crops, seen: !!P && !hidden, closed: closed(b), agreed: b.agreed === sign(b) };
    }
    function start(b, ids, agreed) {
      const why = missing(b); if (why) throw fail(400, why); if (!Array.isArray(ids) || !ids.length) throw fail(400, "Tick at least one bot");
      const shutOff = closed(b); if (shutOff) throw fail(409, shutOff);
      if (b.agreed !== sign(b)) { if (!agreed) throw fail(409, "Look at what the build will use first, then start it."); b = s.set(b.id, { ...b, agreed: sign(b) }); }
      const started = [], refused = [];
      if (b.done) { if (b.result?.leftAt?.length) s.setTemps(b.id, [...s.temps(b.id), ...b.result.leftAt]);   // another try at those helper blocks
        b = s.set(b.id, { ...b, done: false, result: null }); sites.delete(b.id); }
      for (const id of ids.map(Number)) {
        const no = whyNot(id); if (no) { refused.push(`${info(id)?.name || id}: ${no}`); continue; }
        halt(id); const { waits = [] } = s.bots()[id] || s.lent()[id] ? {} : lending.look(id); lending.lend(id, waits); s.setBot(id, b.id); started.push(id);
        if (waits.length || s.lent()[id]) { ctx.bots.notify(id, `Base building: its own job waits until the build is done`, "info"); begin(id).catch(e => ctx.log("error", `Base building: ${e.message}`)); }
        else if (shared.controller?.hold?.(id, "building")) { paused.add(id); ctx.bots.notify(id, "Base building: starts when the current request is done", "info"); } else startRunner(id);
      }
      if (started.length) { ctx.bots.rolesChanged?.(); ctx.log("info", `Base building: ${started.length} bots started on ${b.name}`); }
      if (!started.length) throw fail(409, refused.join(". ")); return { started: started.length, refused };
    }
    function stop(ids) { for (const id of ids) { s.setBot(id, null); paused.delete(id); halt(id); ctx.bots.notify(id, "Base building stopped", "info"); } ctx.bots.rolesChanged?.(); }

    // ---- Page
    const seen = new Map();
    function buildView(b) {
      const bp = planOf(b), site = sites.get(b.id), at = seen.get(b.id);
      let prog = null; if (site) { if (at && Date.now() - at.t < 2500) prog = at.p; else { prog = site.project.progress(); seen.set(b.id, { t: Date.now(), p: prog }); } }
      const { plan, ...rest } = b, r = bp?.report;
      return { ...rest, plan, missing: missing(b), closed: closed(b), bots: botsOf(b.id), progress: prog, waiting: site ? site.supplies.last() : null, leftover: site ? site.team.leftover : 0,
        size: bp ? { x: bp.sx, y: bp.sy, z: bp.sz, blocks: bp.blockCount ??= bp.count() } : null, parts: (bp?.groups || []).map(g => ({ name: g.name, notes: g.notes })),
        proof: r ? { off: !!r.off, lights: Array.isArray(r.lights) ? r.lights.length : r.lights || 0, slabs: Array.isArray(r.capped) ? r.capped.length : r.capped || 0, unsafe: r.unsafe?.length || 0 } : null };
    }
    const spot = p => ({ x: Math.floor(p.x), y: Math.floor(p.y + 0.4), z: Math.floor(p.z) });
    const view = () => ({ builds: s.builds().map(buildView), plugins: { storage: !!shared.storage?.sources, crafting: !!shared.crafting?.request, gathering: !!shared.gathering?.collect || !!shared.controller?.supply },
      bots: ctx.bots.list().map(b => { const bot = live.get(b.id), bid = s.bots()[b.id] || null; return { id: b.id, name: b.name, status: b.state?.status || "offline", build: bid, paused: paused.has(b.id) || lending.waiting(b.id), lends: (n => n.length ? n.map(x => shared.jobs[x]?.label || x).join(" and ") : bid ? null : lending.look(b.id).text || null)(lending.jobs(b.id)), why: bid ? null : whyNot(b.id), work: runners.get(b.id)?.view() || null, position: bot?.entity ? spot(bot.entity.position) : null }; }) });
    const handle = fn => async (req, res) => { try { const result = await fn(req); res.json({ ...view(), ...(result !== undefined ? { result } : {}) }); } catch (e) { if (!e.status) ctx.log("error", `Base building page: ${e.message}`); res.status(e.status || 500).json({ error: e.message }); } };
    const buildOf = req => { const b = s.build(req.params.bid); if (!b) throw fail(404, "No such build"); return b; };
    const idle = b => { if (botsOf(b.id).length) throw fail(409, "Bots are working on that build. Stop them first."); return b; };
    const botOf = req => { const bot = live.get(Number(req.body?.bot)); if (!bot?.entity) throw fail(409, "That bot isn't in the game"); return bot; };
    function create(v, source) {
      const b = s.add(store.validate(v, { ...store.DEFAULTS, ...v }, registry())); if (source) s.savePlan(b.id, "source", source);
      try { draw(b); } catch (e) { s.remove(b.id); throw e; } return { id: b.id };
    }
    const http = ctx.http;
    http.get("/building", handle(() => undefined));
    http.get("/building/options", (req, res) => { const reg = registry(); res.json({ rooms: Object.fromEntries(Object.entries(ROOMS).map(([k, r]) => [k, { label: r.label, about: r.about, options: r.options }])), defaults: planner.DEFAULTS, lamps: planner.LAMPS, woods: reg.blocksArray.filter(b => /_fence$/.test(b.name) && !/nether_brick/.test(b.name)).map(b => b.name.replace("_fence", "")), walls: reg.blocksArray.map(b => b.name).filter(n => planner.wallOk(n, reg)) }); });
    http.post("/building/builds", handle(req => { const b = req.body || {}; return create({ name: b.name || `Base ${s.builds().length + 1}`, kind: "rooms", plan: planner.validate(b.plan || {}, planner.DEFAULTS, registry()) }); }));
    http.put("/building/builds/:bid", handle(req => {
      const b = buildOf(req), v = store.validate(req.body || {}, b, registry()), same = k => JSON.stringify(v[k]) === JSON.stringify(b[k]), redraw = !same("plan") || !same("turn") || !same("proofFile"), move = !same("at") || !same("clear") || !same("crops") || !same("name");
      if (redraw || !same("at") || !same("clear") || !same("crops")) idle(b);
      if (redraw || !same("at")) { if (s.temps(b.id).length && b.at) throw fail(409, "Helper blocks of this build still stand. Let the bots finish it, or delete it and start a new one."); v.done = false; v.result = null; }
      const n = s.set(b.id, v); if (redraw) { try { draw(n); } catch (e) { s.set(b.id, b); draw(b); throw e; } } else if (move && !botsOf(b.id).length) sites.delete(b.id);
    }));
    http.delete("/building/builds/:bid", handle(req => { const b = idle(buildOf(req)); s.remove(b.id); plans.delete(b.id); sites.delete(b.id); }));
    http.post("/building/builds/:bid/here", handle(req => { const b = idle(buildOf(req)); if (s.temps(b.id).length && b.at) throw fail(409, "Helper blocks of this build still stand at the old place."); s.set(b.id, { ...b, at: spot(botOf(req).entity.position), done: false, result: null }); sites.delete(b.id); }));
    http.post("/building/builds/:bid/start", handle(req => start(buildOf(req), req.body?.bots, !!req.body?.agreed)));
    http.get("/building/builds/:bid/before", (req, res) => { try { res.json(before(buildOf(req))); } catch (e) { if (!e.status) ctx.log("error", `Base building page: ${e.message}`); res.status(e.status || 500).json({ error: e.message }); } });
    http.post("/building/builds/:bid/stop", handle(req => { const b = buildOf(req), only = req.body?.bots; stop(botsOf(b.id).filter(id => !only || only.map(Number).includes(id))); }));
    http.post("/building/builds/:bid/retry", handle(req => { const site = sites.get(buildOf(req).id); if (!site) throw fail(409, "Start a bot on it first"); const t = site.team; for (const p of t.left || []) site.project.addTemp(...p); t.left = []; t.leftover = 0; return { again: site.project.retry() }; }));
    http.post("/building/bots/:id/stop", handle(req => { stop([Number(req.params.id)]); }));
    http.get("/building/builds/:bid/materials", (req, res) => { try {
      const b = buildOf(req), bp = planOf(b); if (!bp) return res.json({ items: [] }); const site = sites.get(b.id), left = new Map(); if (site?.project.seen()) for (const n of site.project.needs()) left.set(n.item, (left.get(n.item) || 0) + n.count);
      const sup = site?.supplies || suppliesOf(b.id), all = bp.materials(registry());
      res.json({ items: Object.entries(all).map(([item, count]) => ({ item, count, left: site?.project.seen() ? left.get(item) || 0 : count, stock: shared.storage ? sup.stock(item) : null })).sort((x, y) => y.count - x.count) });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); } });
    // One layer of the plan for the picture: names, and one number per cell (0: nothing planned).
    http.get("/building/builds/:bid/layer/:y", (req, res) => { try {
      const b = buildOf(req), bp = planOf(b); if (!bp) throw fail(404, "No plan yet"); const y = Math.max(0, Math.min(bp.sy - 1, Number(req.params.y) || 0)), n = bp.sx * bp.sz, used = new Map([[0, 0]]), names = [null], cells = new Array(n);
      for (let k = 0; k < n; k++) { const c = bp.cells[y * n + k]; if (!used.has(c)) { used.set(c, names.length); names.push(bp.palette[c]?.name || "air"); } cells[k] = used.get(c); }
      res.json({ y, sx: bp.sx, sz: bp.sz, sy: bp.sy, names, cells, entrance: bp.entrance || null });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); } });
    http.post("/building/files", handle(async req => {
      const parts = []; let size = 0; for await (const c of req) { size += c.length; if (size > 32 * 1024 * 1024) throw fail(413, "That file is over 32 MB"); parts.push(c); }
      if (!size) throw fail(400, "That file is empty");
      const file = String(req.query.name || "schematic").slice(0, 120), bp = files.read(Buffer.concat(parts), file), unknown = [...new Set(bp.palette.filter((p, i) => i > 1 && !registry().blocksByName[p.name]).map(p => p.name))];
      if (unknown.length) throw fail(400, `This game version doesn't know: ${unknown.slice(0, 5).join(", ")}`);
      return create({ name: bp.label.slice(0, 40) || "Schematic", kind: "file", file }, bp);
    }));
    // From the world, between two corners a bot can see: a copy to build again, or lights for a place that stands already.
    http.post("/building/copy", handle(req => {
      const bot = botOf(req), { corner1, corner2, mode } = req.body, a = store.pos(corner1), c = store.pos(corner2); if (!a || !c) throw fail(400, "Set both corners first");
      const box = { x1: Math.min(a.x, c.x), y1: Math.min(a.y, c.y), z1: Math.min(a.z, c.z), x2: Math.max(a.x, c.x), y2: Math.max(a.y, c.y), z2: Math.max(a.z, c.z) }, reg = registry(), f = facts(reg);
      const view = world.viewOf(bot, f), bp = world.read(view, box, reg), at = { x: box.x1, y: box.y1, z: box.z1 };
      if (mode !== "proof") { world.onlyBuilt(bp, f); return create({ name: String(req.body.name || "Copy").slice(0, 40), kind: "file", file: "copied from the world", proofFile: false }, bp); }
      const { plan, report } = world.lights(bp, f, { lamp: planner.LAMPS.includes(req.body.lamp) ? req.body.lamp : "torch" });
      if (!plan.count()) throw fail(409, report.unsafe.length ? `Nothing can be added, but ${report.unsafe.length} spots stay open to mobs` : "Nothing to do: no normal mob can spawn there now");
      plan.report = report; return create({ name: String(req.body.name || "Spawnproofing").slice(0, 40), kind: "proof", file: "an existing place", at }, plan);
    }));
    ctx.ui?.addPage?.("/building");
  },
  shutdown() { stopAll(); }
};
