// TorikBot base building plugin. Bots build a base from start to finish: rooms picked from a list
// and joined by closed tunnels, or a schematic (.litematic, .schem, .nbt), also one from the folder of saved designs. Everything is planned so
// that normal mobs can't spawn in it. Any number of bots work on one build together: they share one
// plan, take materials from storage, ask Crafting, the Controller and Gathering for what is missing,
// and take their helper blocks away again. A build holds all its settings; a bot added to it uses them.
const store = require("./src/store");
const planner = require("./src/planner"), wants = require("./src/wants"), landing = require("./src/landing"), loader = require("./src/loader"), starts = require("./src/starts");
const files = require("./src/files");
const designs_ = require("./src/designs"), path = require("node:path");
const world = require("./src/world");
const { ROOMS, lean } = require("./src/rooms"), { spots } = require("./src/blueprint"), { spotsOf, blocksXp } = require("./src/spots");
const { Vec3 } = require("vec3");
const { facts } = require("./src/blocks");
const lids = require("./src/lids");
const { regrown, createProject, FILLER, HOLDS } = require("./src/project");
const colors = require("./src/colors");
const { createRunner } = require("./src/runner");
const { createSupplies } = require("./src/supplies"), { createDrops } = require("./src/drops");
const { createLending } = require("./src/lending");
const lib = require("./src/core-lib");
const { createTravel, native } = require("./src/travel");
const { createCrews } = require("./src/crew");
const { createPace } = require("./src/shop");
const zones = require("./src/zones");
const spawn = require("./src/spawn");
const { rank } = require("./src/order"), { createTracker, REST, WORK } = require("./src/tracker"), { createUnmet } = require("./src/unmet"), { createLures } = require("./src/lure");
const fail = (status, msg) => Object.assign(new Error(msg), { status });
let handmade = null; try { handmade = require("./src/handmade"); } catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }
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
    // Where the chests are, and the way there and out of the End (src/travel.js).
    const chestCache = { at: 0, list: [] }, chests = () => { if (Date.now() - chestCache.at > 10000) { chestCache.at = Date.now(); try { chestCache.list = ctx.db.prepare("SELECT x,y,z FROM chests WHERE enabled=1").all(); } catch { chestCache.list = []; } } return chestCache.list; };
    const travel = createTravel({ live, chests, lib, goals: ctx.bot?.goals, first: () => ctx.bots.storageBotIds?.() || [ctx.bots.storageBotId?.()].filter(Boolean), log: (l, m) => ctx.log(l, `Base building: ${m}`) });

    // How long getting things really takes, for the choice between gathering and buying.
    const pace = createPace({ get: () => { try { return JSON.parse(ctx.db.prepare("SELECT value FROM settings WHERE key='building_pace'").get()?.value || "null"); } catch { return null; } }, put: v => ctx.db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('building_pace',?)").run(JSON.stringify(v)) });
    // What the shop sells of a list, for the page.
    function shopHas(b, list) { const shop = b.shop && shared.shop; if (!shop?.state?.().ok) return []; const stock = new Set(shop.items("buy")); return list.filter(x => stock.has(x.item)); }
    const shopView = b => { if (!b.shop) return { on: false, ready: !!shared.shop }; const l = shared.shop?.ledger(`building:${b.id}`) || {}, team = sites.get(b.id)?.team, st = shared.shop?.state?.(); return { on: true, ready: !!shared.shop, why: team?.shopWhy || (st && !st.ok && st.code !== "unread" ? st.why : null), spent: l.spent || 0, earned: l.earned || 0, last: (l.last || []).slice(0, 5), notes: [...(team?.shopNotes?.values() || [])].sort((a, c) => c.at - a.at).slice(0, 30).map(({ item, way, why }) => ({ item, way, why })) }; };
    const designs = designs_.create(path.join(process.env.TORIKBOT_DATA_DIR || path.resolve(__dirname, "../../data"), "building-designs"));

    // ---- What the bots work on (src/tracker.js): one for each build, saved now and then
    const trackers = new Map(), heard = new Set(), track = bid => { if (!heard.has(bid)) { heard.add(bid); fresh(bid); } if (!trackers.has(bid)) trackers.set(bid, createTracker({ project: () => sites.get(bid)?.project || null, saved: s.tasks(bid), log: e => ctx.log("warn", `Base building: the list of tasks: ${e.message}`), version: require("./package.json").version })); return trackers.get(bid); };
    // The build ran in another thread for a while (several cores): what that one saved is what counts.
    const fresh = bid => ctx.db.onOtherWrite?.(`building_tasks_${bid}`, () => { if (botsOf(bid).some(id => runners.has(id))) return; trackers.delete(bid); const site = sites.get(bid); if (site) site.team.track = track(bid); });
    const saveTracks = () => { for (const [bid, t] of trackers) if (t.changed() && s.build(bid)) try { s.setTasks(bid, t.dump()); } catch (e) { ctx.log("warn", `Base building: ${e.message}`); } };
    // ---- What they couldn't get themselves, and what they bought (src/unmet.js): kept the same way
    const lists = new Map(), heardOf = new Set(), unmetOf = bid => { if (!heardOf.has(bid)) { heardOf.add(bid); ctx.db.onOtherWrite?.(`building_unmet_${bid}`, () => { if (botsOf(bid).some(id => runners.has(id))) return; lists.delete(bid); const site = sites.get(bid); if (site) site.team.unmet = unmetOf(bid); }); } if (!lists.has(bid)) lists.set(bid, createUnmet({ saved: s.unmet(bid), log: e => ctx.log("warn", `Base building: the list of missing items: ${e.message}`) })); return lists.get(bid); };
    const saveUnmet = () => { for (const [bid, u] of lists) if (s.build(bid)) try { lookUnmet(s.build(bid)); if (u.changed()) s.setUnmet(bid, u.dump()); } catch (e) { ctx.log("warn", `Base building: ${e.message}`); } };
    // What is still missing for the build now. A crew on its own is asked itself, else it is what storage and Crafting said.
    function lookUnmet(b) {
      const site = sites.get(b.id); if (b.done) { if (site) unmetOf(b.id).look({ left: new Map() }); return; } if (!site?.project.seen() || Date.now() - (site.unmetAt || 0) < 3000) return; const r = botsOf(b.id).map(id => runners.get(id)).find(Boolean); if (!r) return; site.unmetAt = Date.now();
      const have = n => { let c = site.supplies.stock(n); for (const m of site.team.carrying.values()) c += m.get(n) || 0; return c; }, left = new Map(); for (const n of site.project.needs()) left.set(n.item, (left.get(n.item) || 0) + n.count); for (const [n, c] of left) left.set(n, Math.max(0, c - have(n)));
      unmetOf(b.id).look({ left, told: new Map(b.alone ? [] : (site.supplies.last()?.stuck || []).map(x => [x.item, x.why || "nothing here can make or gather it"])), why: n => { const w = r.whyNot(n); return !w || w.parts.length && w.parts.every(p => have(p) > 0) ? null : w.why; } });   // with the parts there somebody makes it
    }
    function unmetView(b) { lookUnmet(b); const on = !!(b.shop && shared.shop); return { ...unmetOf(b.id).view({ ledger: shared.shop?.ledger(`building:${b.id}`), notes: sites.get(b.id)?.team.shopNotes, shop: on }), shop: on, only: !!b.shopOnly, done: !!b.done, started: !!sites.get(b.id)?.project.seen() }; }
    let lures = null;   // src/lure.js, further down
    stopAll = () => { lures?.close(); for (const id of [...runners.keys()]) halt(id); saveTracks(); saveUnmet(); };

    // ---- Plans
    const plans = new Map();   // build id -> the finished plan
    function planOf(b) { if (!plans.has(b.id)) { const p = s.plan(b.id, "final"); if (p) { loader.adopt(p); if (b.plan?.wall) { lean(p, b.plan.wall); lids.adopt(p, facts(registry()), b.plan.wall); } plans.set(b.id, p); } } return plans.get(b.id) || null; }
    function draw(b) {
      const reg = registry(); let bp = null;
      if (b.kind === "rooms") { if (b.plan.rooms?.length) bp = planner.build(b.plan, reg).rotated(b.turn); }
      else {
        const src = s.plan(b.id, "source"); if (!src) throw fail(404, "That build has lost its file. Add it again.");
        bp = src.rotated(b.turn);
        const f = facts(reg), way = { blocks: false, light: true, minLight: 1 };
        if (b.kind === "file") bp.report = b.proofFile && b.design?.proof !== false ? spawn.proof(bp, f, { ...way, minLight: 1, lamp: "torch", ceiling: null, slab: null, floors: false }) : { ...spawn.check(bp, f, way), lights: 0, capped: 0, off: true };
      }
      plans.delete(b.id); sites.delete(b.id);
      if (bp) { s.savePlan(b.id, "final", bp); plans.set(b.id, bp); } else s.dropPlan(b.id, "final");
      return bp;
    }
    // Where a base stands: the way in is at the place that was set, or, on several floors, the middle of the storage room.
    const originOf = (b, bp) => bp.middle ? { x: b.at.x - bp.middle.x, y: b.at.y - bp.middle.y, z: b.at.z - bp.middle.z } : bp.entrance ? { x: b.at.x - bp.entrance.x, y: b.at.y - bp.entrance.y, z: b.at.z - bp.entrance.z } : { ...b.at };
    function siteOf(b) {
      if (sites.has(b.id)) return sites.get(b.id);
      const bp = planOf(b); if (!bp || !b.at) return null;
      let timer = null;
      landing.adopt(bp);
      const project = createProject({ id: b.id, name: b.name, bp, origin: originOf(b, bp), clear: b.clear && b.kind !== "proof", crops: !!b.crops, temps: s.temps(b.id), registry: registry(), before: s.stood(b.id), onBefore: v => s.setStood(b.id, v), end: b.dimension === "the_end" || b.plan?.site === "end",
        onTemps: l => { site.temps = l; if (!timer) timer = setTimeout(() => { timer = null; s.setTemps(b.id, site.temps); }, 1000); timer?.unref?.(); } });
      if (b.given?.length) project.setGiven(b.given); if (b.lent?.length) project.setLent(b.lent);
      for (const [x, y, z] of bp.openings || []) project.ours.add(x + project.origin.x, y + project.origin.y, z + project.origin.z);   // a wall the bots built, now the way to a room added later
      const site = { project, temps: s.temps(b.id), supplies: suppliesOf(b.id), team: { track: track(b.id), unmet: unmetOf(b.id), carrying: new Map(), sites: new Map(), planning: new Set(), away: new Map(), tried: new Map(), holes: new Map(), paths: new Map(), tidy: new Map(), blind: { ok: 0, bad: 0 }, leftover: 0, coming: () => crews.coming(b.id), size: () => Math.max(1, botsOf(b.id).filter(id => runners.has(id)).length) } };
      sites.set(b.id, site); return site;
    }
    // The storage a bot may use: the main one, or for a crew on its own the one in its own base, once that stands.
    // Not the one of another base it was at before: a bot that had just come to a new base went on fetching there.
    const belongs = new Map(), storageRec = id => { let k = belongs.get(id); if (!k || k.until < Date.now()) { let r = null; try { const n = shared.storages?.idOf?.(id); r = n == null ? null : shared.storages.list?.().find(x => x.id === n) || null; } catch {} belongs.set(id, k = { r, until: Date.now() + 2000 }); } return k.r; };
    const crewStorage = id => { try { const r = storageRec(id), bid = s.bots()[id]; if (r?.build != null && bid && r.build !== bid) return null; return shared.storages?.of?.(id) || null; } catch { return null; } };
    const suppliesOf = (bid, drops = createDrops()) => createSupplies({ drops: () => s.build(bid)?.alone ? drops : null, shared: () => { const b = s.build(bid); if (!b?.alone) return globalThis.TorikBotShared || {}; const id = botsOf(bid)[0]; return { storage: id ? crewStorage(id) : null, gathering: shared.gathering }; }, registry: registry(), log: ctx.log, useBooks: () => !!s.build(bid)?.useBooks, reach: () => reach(bid), grows: n => starts.isStart(n) && !!s.build(bid)?.alone && !!shared.farming?.tends?.() });
    // Can any bot of this build get to the chests? One with its home there can, one with its home at the
    // build only when another bot of ours stands beside them.
    const reached = new Map();
    function reach(bid) {
      const c = reached.get(bid); if (c && Date.now() - c.at < 3000) return c.ok;
      const ids = botsOf(bid), b = s.build(bid), ok = b?.alone ? ids.some(id => crewStorage(id)) : (!ids.length || ids.some(id => !s.homes()[id]) || (!!b && storageClose(b, Math.max(b.walkMax, b.hikeMax))) || travel.depots(null).length > 0); reached.set(bid, { at: Date.now(), ok }); return ok;
    }
    // Farms and protected areas the build would reach into: bots don't work there.
    const boxOf = b => { const bp = planOf(b); if (!bp || !b.at) return null; const o = originOf(b, bp); return { x1: o.x, y1: o.y, z1: o.z, x2: o.x + bp.sx - 1, y2: o.y + bp.sy - 1, z2: o.z + bp.sz - 1 }; };
    const areaCache = { at: 0, list: [] }, areas = () => { if (Date.now() - areaCache.at > 3000) { areaCache.list = zones.areas(ctx.db); areaCache.at = Date.now(); } return areaCache.list; };
    function closed(b, box = boxOf(b)) {
      if (!box) return null; const [low, high] = b.kind === "rooms" && b.plan.site === "end" ? [0, 255] : [-64, 319];
      if (box.y1 < low || box.y2 > high) return `This build is ${box.y2 - box.y1 + 1} blocks high and doesn't fit there. ${box.y1 < low ? `Set the place at least ${low - box.y1} blocks higher` : `Set the place at least ${box.y2 - high} blocks lower`}.`;
      const hit = zones.overlaps(areas(), box, b.kind === "proof"); if (!hit.length) return null;
      return `This build reaches into ${[...new Set(hit.map(a => a.name))].slice(0, 4).join(", ")}, where bots may not dig or place. Move the build${b.kind === "proof" ? "" : ` at least ${zones.MARGIN + 1} blocks away from it`}.`;
    }
    // What stands where the build goes, as far as the bot can see it. -> { seen: 0..1, placed: { block: count }, text } | null
    async function ground(b, bot) {
      const bp = planOf(b); if (!bp || b.kind === "proof") return null; const o = originOf(b, bp), f = facts(registry()), placed = {}, v = new Vec3(0, 0, 0); let all = 0, seen = 0, rock = 0, n = 0;
      for (let i = 0; i < bp.cells.length; i++) {
        if (!bp.cells[i]) continue; const p = bp.xyz(i); all++; if (++n % 4000 === 0) { await new Promise(setImmediate); if (!bot.entity) return null; }
        const w = bot.blockAt(v.set(p.x + o.x, p.y + o.y, p.z + o.z), false); if (!w) continue; seen++; const d = f.describe(w.stateId); if (!d || d.air || d.fluid || bp.either?.get(i) === d.name) continue; if (d.natural || d.replaceable) rock++; else placed[d.name] = (placed[d.name] || 0) + 1;
      }
      const l = Object.entries(placed).sort((x, y) => y[1] - x[1]), part = all ? seen / all : 0, there = l.slice(0, 4).map(([k, c]) => `${c} ${k.replace(/_/g, " ")}`).join(", ");
      return { seen: part, placed, rock, text: `${part > 0.995 ? "" : `The bot sees ${Math.floor(part * 100)}% of the space from there. `}${l.length ? `Blocks somebody placed are in the way and will be left alone: ${there}${l.length > 4 ? " and more" : ""}` : rock ? `Nothing somebody placed is in the way, only ${rock} natural blocks` : "The space is free"}` };
    }
    // A design that needs room around it, such as a shulker farm: shulkers settle on any block near them. So it doesn't
    // start next to another build, and no other build starts next to it.
    function crowded(b) {
      const box = boxOf(b); if (!box) return null;
      for (const o of s.builds()) {
        const need = o.id === b.id || o.kind === "proof" || !(o.agreed || o.done || botsOf(o.id).length) ? 0 : Math.max(b.design?.apart || 0, o.design?.apart || 0), other = need && boxOf(o); if (!other || (b.dimension && o.dimension && b.dimension !== o.dimension)) continue;
        const gap = Math.max(...["x", "y", "z"].map(k => Math.max(box[`${k}1`] - other[`${k}2`], other[`${k}1`] - box[`${k}2`]) - 1));
        if (gap < need) return `This build is ${gap < 0 ? "in the same place as" : `${gap} blocks from`} ${o.name}, and ${b.design?.apart >= need ? "it" : "that one"} needs ${need} free blocks around it. Move it further away.`;
      }
      return null;
    }
    // Is storage close enough to walk between it and the build?
    function storageClose(b, most) {
      const box = boxOf(b), n = s.build(b.id) || b, max = most ?? n.walkMax; if (n.alone) return !!crewStorage(botsOf(b.id)[0]); if (!box || (b.dimension && b.dimension !== travel.storageWorld())) return false;
      return chests().some(c => Math.hypot(Math.max(box.x1 - c.x, 0, c.x - box.x2), Math.max(box.y1 - c.y, 0, c.y - box.y2), Math.max(box.z1 - c.z, 0, c.z - box.z2)) <= max);
    }
    // Where something is, in words: the room it is in, or the one closest to it.
    function whereIs(bp, [x, y, z]) {
      const gap = (v, a, b) => Math.max(a - v, 0, v - b), l = (bp?.areas || []).filter(a => a.box).map(a => { const q = a.box, d = [gap(x, q.x1, q.x2), gap(y, q.y1, q.y2), gap(z, q.z1, q.z2)]; return { name: a.name, d, far: Math.hypot(...d), size: (q.x2 - q.x1) * (q.y2 - q.y1) * (q.z2 - q.z1), over: y > q.y2 }; }).sort((a, b) => a.far - b.far || a.size - b.size)[0];
      return !l ? "" : !l.far ? `in the ${l.name}` : l.d[1] && !l.d[0] && !l.d[2] ? `${l.over ? "over" : "under"} the ${l.name}` : `beside the ${l.name}`;
    }
    const placesOf = (b, l) => { const bp = planOf(b), o = bp && originOf(b, bp); return !bp ? l : l.map(x => ({ ...x, where: whereIs(bp, [x.at[0] - o.x, x.at[1] - o.y, x.at[2] - o.z]) })); };
    // What stands in and around the build without being in its plan, and the spots mobs can spawn in, as one bot there sees it.
    async function inspect(b, project, bot, extras = true) {
      const at = project.viewOf(bot), seen = world.read(at, project.box, registry()), o = project.origin; seen.dark = project.bp.dark;
      const dim = spawn.check(seen, project.facts, { blocks: false, light: true, minLight: 1 }).dim.map(([x, y, z]) => ({ at: [x + o.x, y + o.y, z + o.z] })), e = extras ? await project.extras(at) : null;
      return { at: Date.now(), dim: placesOf(b, dim.slice(0, 500)), dimCount: dim.length, ...(e ? { extras: placesOf(b, e.list.slice(0, 2000)), extraCount: e.list.length, unseen: e.unseen } : {}) };
    }
    // Finished once: from here on what appears there is asked about, not taken for the bots' own (project.js, over).
    const closeBook = b => { sites.get(b.id)?.project.close(); const v = s.stood(b.id); if (v) s.setStood(b.id, { cols: [], had: v.had, over: true }); };
    // Helper blocks nobody could reach: another try at those when the build goes on.
    const leftBack = b => { if (b.result?.leftAt?.length) s.setTemps(b.id, [...new Map([...s.temps(b.id), ...b.result.leftAt].map(p => [p.join(), p])).values()]); };
    // The floor under the chests by the door of a storage room gets its colors last (src/colors.js): the plan is changed for those few spots
    // and the same bots go on. painted: when that began, or true once it is over.
    const unpainted = b => b.kind === "rooms" && !b.painted ? colors.spots(planOf(b)) : [];
    function repaint(b, list, kinds, painted) {
      const bp = planOf(b), site = sites.get(b.id), ids = botsOf(b.id).filter(id => runners.has(id)), n = colors.paint(bp, list, kinds); for (const id of ids) halt(id);
      if (n) { s.savePlan(b.id, "final", bp); plans.set(b.id, bp); if (site) s.setTemps(b.id, [...site.project.tempList(), ...(site.team.left || [])]); sites.delete(b.id); }
      s.set(b.id, { ...s.build(b.id), painted }); setTimeout(() => { for (const id of ids) if (s.bots()[id] === b.id && !runners.has(id)) startRunner(id); }, 1000).unref?.(); return n;
    }
    function paintNext(b, site) {
      const list = unpainted(b); if (!list.length) return false; const { project, supplies } = site, o = project.origin, eye = [...live].find(([id, x]) => s.bots()[id] === b.id && x.entity)?.[1], at = eye && project.viewOf(eye), maker = b.alone ? botsOf(b.id).map(id => runners.get(id)).find(Boolean) : null;
      for (const x of list) { const p = planOf(b).xyz(x.i), d = at?.(p.x + o.x, p.y + o.y, p.z + o.z); if (d && (colors.IS[x.color].test(d.name) || !d.empty && d.name !== x.was && !FILLER.includes(d.name))) x.name = colors.IS[x.color].test(d.name) ? d.name : x.was; }   // somebody did it already, or put something else there, which stays
      const kinds = {}, carried = n => [...site.team.carrying.values()].reduce((c, m) => c + (m.get(n) || 0), 0); for (const c of ["red", "green"]) { const n = list.filter(x => x.color === c && !x.name).length; if (n) kinds[c] = colors.choose(c, n, { stock: k => supplies.stock(k) + carried(k), possible: k => !!maker && !maker.whyNot(k) }); }
      if (!list.some(x => x.name || kinds[x.color])) { ctx.log("info", `Base building: nobody can get a red or green block for under the chests of ${b.name}, so the floor stays as it is`); s.set(b.id, { ...s.build(b.id), painted: true }); return false; }
      ctx.log("info", `Base building: ${b.name} stands. Now the floor under the chests by the door gets its colors: ${["red", "green"].filter(c => kinds[c]).map(c => `${kinds[c].replace(/_/g, " ")} under the ${c === "red" ? "dump chests" : "output chest"}`).join(", ") || "they lie there already"}`);
      repaint(b, list, kinds, Date.now()); return true;
    }
    // Nobody could get the blocks for two hours: the floor stays as it was, and the build is over without them.
    function paintOver(b, project) {
      if (typeof b.painted !== "number" || Date.now() - b.painted < 2 * 3600000 || !project.seen()) return; const bp = planOf(b), list = [];
      for (const i of colors.under(bp)) if (project.status[i] !== 1) list.push({ i, name: b.plan?.wall || "cobbled_deepslate" });
      if (list.length) ctx.log("info", `Base building: nobody could get the colored blocks for under the chests of ${b.name}, so ${list.length} spots keep their floor`); if (list.length) repaint(b, list, {}, true); else s.set(b.id, { ...b, painted: true });
    }
    // Everything stands: look over the real thing once, then let the bots go.
    function finished(b, bot) {
      if (s.build(b.id)?.done) return;
      const site = sites.get(b.id); if (!site) return; if (paintNext(s.build(b.id), site)) return; const { project } = site; if (b.kind === "rooms") handOver(b, project, project.rooms());
      let found = null;
      try { const seen = world.read(project.viewOf(bot), project.box, registry()); seen.dark = project.bp.dark; const l = spawn.check(seen, project.facts, { blocks: false, light: true, minLight: 1 }).dim, q = project.origin; found = { unsafe: l.length, dim: placesOf(b, l.slice(0, 200).map(([x, y, z]) => ({ at: [x + q.x, y + q.y, z + q.z] }))) }; } catch (e) { ctx.log("warn", `Base building: couldn't check the finished build: ${e.message}`); }
      const bp = project.bp, o = project.origin, shaft = project.rooms().filter(r => { const d = bp.doors?.[r.g - 1]; return d && inShaft(project, r.type, r.box, { x: d.x + o.x, y: d.y + o.y, z: d.z + o.z }); });
      const p = project.progress(), text = `${b.name} is finished: ${p.done} blocks${p.stuck ? `, ${p.stuck} spots left for you to look at` : ""}${site.team.leftover ? `, ${site.team.leftover} helper blocks the bots couldn't reach to take away` : ""}${shaft.length ? `. The ${shaft.map(r => r.name).join(" and the ")} can't be used before the blocks in its shaft are gone: take them out and start the build again` : ""}`;
      // A crew on its own goes on by itself when there is something to build again (wake).
      if (b.alone) s.set(b.id, { ...s.build(b.id), crew: crewOf(s.build(b.id)), away: null, held: project.rooms().filter(r => r.aside && !r.done).map(r => ({ g: r.g, type: r.type })) });
      s.set(b.id, { ...s.build(b.id), done: true, result: { at: Date.now(), done: p.done, stuck: p.stuck, shaft: shaft.map(r => r.g), problems: p.problems, unsafe: found?.unsafe ?? null, dim: found?.dim || [], leftover: site.team.leftover, leftAt: (site.team.left || []).slice(0, 200), strays: project.doubtful().slice(0, 2000), tidied: true } });
      // What stands there and isn't in the plan, for the page.
      project.extras(project.viewOf(bot)).then(e => { const n = s.build(b.id); if (n?.done && n.result) s.set(b.id, { ...n, result: { ...n.result, extras: placesOf(b, e.list.slice(0, 300)), extraCount: e.list.length } }); }).catch(e => ctx.log("warn", `Base building: couldn't list what else stands at ${b.name}: ${e.message}`)).finally(() => { if (s.build(b.id)?.done) closeBook(b); });
      ctx.log("info", `Base building: ${text}`);
      for (const id of botsOf(b.id)) { s.setBot(id, null); shared.jobDone?.(id, "building"); ctx.bots.notify(id, `Base building: ${text}`, "info"); setTimeout(() => halt(id), 0); }
      ctx.bots.rolesChanged?.();
    }

    // A crew on its own makes everything itself: what stays with the user is only what none of its bots can get.
    function ownWaits(site) {
      const no = new Set(site.team.short?.cannot || []), sum = new Map(); if (!no.size || !site.project.seen()) return null; for (const n of site.project.needs()) if (no.has(n.item)) sum.set(n.item, (sum.get(n.item) || 0) + n.count);
      for (const n of sum.keys()) sum.set(n, sum.get(n) - site.supplies.stock(n)); for (const m of site.team.carrying.values()) for (const [n, c] of m) if (sum.has(n)) sum.set(n, sum.get(n) - c);
      const stuck = [...sum].filter(([, c]) => c > 0).map(([item, count]) => ({ item, count, how: "the bots can't make or find it" })); return { at: Date.now(), lack: stuck, stuck, under: [], text: "" };
    }

    const extrasOf = new Map();   // build -> what a look found, for a minute
    // What somebody picked on the page to have taken away counts as the bots' from then on (take).
    const asked = b => new Set(b.done && !b.result?.tidied ? (b.result?.leftAt || []).map(String) : s.temps(b.id).map(String));
    async function extrasView(b) { const v = await extrasSeen(b), a = asked(s.build(b.id) || b); return { ...v, extras: v.extras.map(x => ({ ...x, ...(a.has(String(x.at)) ? { whose: "bots" } : {}), ...(HOLDS.test(x.name) ? { holds: true } : {}) })) }; }
    // Blocks of that list the bots are to take away: only ones that really stand there now. A chest or the like stays, somebody may keep things in it.
    async function take(b, at) {
      if (!Array.isArray(at) || !at.length || at.length > 2000 || !at.every(p => Array.isArray(p) && p.length === 3 && p.every(Number.isInteger))) throw fail(400, "Pick blocks from the list");
      extrasOf.delete(b.id); const v = await extrasView(b); if (!v.live) throw fail(409, "A bot has to be at the build to see what stands there now"); const picks = new Set(at.map(String)), l = v.extras.filter(x => picks.has(String(x.at)) && x.whose !== "bots" && !x.holds).map(x => x.at); b = s.build(b.id);
      if (!l.length) throw fail(409, "Those are gone already, or the bots take them away already"); const site = sites.get(b.id);
      if (b.done) s.set(b.id, { ...b, result: { ...b.result, leftAt: [...(b.result?.tidied ? [] : b.result?.leftAt || []), ...l], tidied: undefined } }); else if (site) for (const p of l) site.project.addTemp(...p); else s.setTemps(b.id, [...s.temps(b.id), ...l]);
      ctx.log("info", `Base building: ${l.length} more blocks at ${b.name} are to be taken away`); if (b.done) wake(s.build(b.id)); b = s.build(b.id); return { count: l.length, start: !botsOf(b.id).length && !(b.alone && b.crew && crewOf(b).length) };
    }
    async function extrasSeen(b) {
      const old = extrasOf.get(b.id); if (old && Date.now() - old.at < 60000) return old; const box = boxOf(b), bot = !box ? null : [...live.values()].find(x => { const p = x.entity?.position; return p && (!b.dimension || travel.worldOf(x) === b.dimension) && Math.hypot(Math.max(box.x1 - p.x, 0, p.x - box.x2), Math.max(box.z1 - p.z, 0, p.z - box.z2)) <= 64; });
      const site = bot && b.at ? siteOf(b) : null; if (site) { const v = { live: true, ...await inspect(b, site.project, bot) }; if (!v.unseen || !b.result?.extras) { extrasOf.set(b.id, v); return v; } }
      const r = b.result; return { live: false, at: r?.at || null, dim: r?.dim || [], dimCount: r?.unsafe ?? null, extras: r?.extras || [], extraCount: r?.extraCount ?? null, unseen: null };
    }
    const strayView = l => { if (!l?.length) return null; const n = new Map(); for (const x of l) n.set(x.name, (n.get(x.name) || 0) + 1); return { count: l.length, kinds: [...n].map(([item, count]) => ({ item, count })), at: l.slice(0, 20).map(x => x.at) }; };

    // ---- Rooms: the bots decide which comes next, and other plugins hear when one is done
    const wanted = () => true;   // (build, room): does anybody have a use for it now?
    const traders = b => b.alone ? [...botsOf(b.id), ...Object.keys(s.homes()).filter(id => s.homes()[id]?.alone)] : null;   // whose trades count: a crew on its own only grows for itself
    const sold = b => { try { const l = b.alone ? shared.librarianReroll?.sells?.(b.id) : null; return Array.isArray(l) || l instanceof Set ? [...l].filter(x => typeof x === "string") : []; } catch { return []; } };   // to the villagers in its hall
    // Its crew has moved away. Without a note of who that was (b.crew) only when every bot on its own is known to live somewhere else.
    const left = b => !crewOf(b).length && (Array.isArray(b.crew) || !Object.keys(s.homes()).some(id => crews.livesAt(Number(id), b) === null));
    // A crew on its own that starts trading what a farm grows gets that farm, once per kind: one that was on hold
    // goes ahead, else it's added to the base. An old pumpkin or melon room (no minecart) stays as it is.
    function grow(b) {
      if (elsewhere(b) || !b.alone || b.kind !== "rooms" || !b.at || adding.has(b.id) || !(b.done ? !left(b) : botsOf(b.id).length)) return;
      const x = wants.farms(s.get, traders(b), sold(b)).find(f => f.wanted && !(b.grown || []).includes(f.type)), bp = x && planOf(b); if (!bp) return;
      const carts = /^(pumpkin|melon)$/.test(x.type), has = (bp.groups || []).flatMap((g, i) => g.type === x.type && (!carts || bp.carts.some(c => bp.group[bp.at(c.x, c.y, c.z)] === i)) ? [i] : []);
      s.set(b.id, { ...b, grown: [...(b.grown || []), x.type], ...(has.length ? { sooner: [...new Set([...(b.sooner || []), ...has])] } : {}) });   // only these: an old room of that kind keeps waiting
      if (has.length) return; ctx.log("info", `Base building: the crew trades ${x.wanted.replace(/_/g, " ")}, so ${b.name} gets a farm for it${b.done && !crewOf(b).length ? ". Start the build again to have it built" : ""}`);
      addRoom(b.id, { type: x.type, options: {} }).catch(e => ctx.log("warn", `Base building: ${x.label} not added: ${e.message}`));
    }
    // What something else at the base is short of, which its crew gets on a trip of its own: the material for the kit (Base kit), rails and carts
    // (Villager rail), and what a bot needs to put an endermite over the Enderman grinder (lure.js).
    const ordered = bid => { try { if (!s.build(bid)?.alone) return []; const l = [shared.villagerRail, shared.baseKit, lures].flatMap(p => { try { const l = p?.wants?.(bid); return Array.isArray(l) ? l : []; } catch { return []; } }); return l.filter(x => typeof x?.item === "string" && x.count > 0).map(x => ({ item: x.item, count: Math.ceil(x.count) })); } catch { return []; } };
    // Done, or done but for the rooms on hold: the crew stays at its base with nothing to do. It goes on when a room was
    // added, or when one of those isn't on hold any more. Only the bots that still live there, and nobody who has another job now.
    // Its crew: whoever is on it, was when it got finished, or has its home there and nowhere else. Going by the ones that were building at the very
    // end left one bot of eleven, which had other work by then: no colored blocks, nothing for the kit, no new rooms.
    function crewOf(b) {
      if (!b.alone) return [...new Set([...botsOf(b.id), ...(b.crew || []), ...(b.away || [])])];
      const known = new Set([...botsOf(b.id), ...(b.crew || []), ...(b.away || [])]), all = new Set([...known, ...Object.keys(s.homes()).map(Number)]);
      return [...all].filter(id => { const on = s.bots()[id]; if (on) return on === b.id; const at = crews.livesAt(id, b); return at || at === null && (known.has(id) || storageRec(id)?.build === b.id); });
    }
    const unfree = new Map();   // build -> when it was said that nobody is free for it
    function wake(b) {
      if (!b.crew || !b.alone || !b.at || adding.has(b.id) || elsewhere(b) || botsOf(b.id).length) return;
      // Finished by a version that counted a grinder with leftovers in its shaft: looked over once more. This version notes what it finds (shaft).
      const old = !!b.done && b.result?.stuck > 0 && !b.result.shaft && (planOf(b)?.areas || []).some(a => /^(endgrinder|mobtower)$/.test(a.kind));
      // Finished with helper blocks nobody got to, by a version that gave them up sooner: once more, only for those.
      const heap = !!b.done && b.result?.leftAt?.length > 0 && !b.result.tidied;
      // Finished before the floor under its storage's chests got colors.
      const plain = !!b.done && unpainted(b).length > 0;
      const more = !b.done || old || heap || plain || (b.held || []).some(r => !(b.later || []).includes(r.type) || (b.sooner || []).includes(r.g)), rest = sites.get(b.id)?.team.errand?.rest || 0; if (!more && (!ordered(b.id).length || Date.now() < rest)) return;
      const all = crewOf(b), works = id => Object.entries(shared.jobs || {}).filter(([k, j]) => { try { return k !== "building" && !!j?.has?.(id); } catch { return false; } }).map(([k, j]) => j.label || k), free = all.filter(id => live.get(id)?.entity && !works(id).length && !whyNot(id));
      if (!free.length) {   // said once an hour, or nobody knows why nothing happens
        const why = !all.length ? "no bot has its home there any more" : all.map(id => `${info(id)?.name || id}: ${!live.get(id)?.entity ? "not in the game" : works(id).join(", ") || whyNot(id)}`).join("; "); if (!(Date.now() - unfree.get(b.id) < 3600000)) { unfree.set(b.id, Date.now()); ctx.log("info", `Base building: ${b.name} has something to do, but none of its crew is free (${why})`); } return;
      }
      if (!more) { const one = free.find(id => live.get(id).torikStorage?.()?.dropoffChest?.(live.get(id))); if (one === undefined) return; ctx.log("info", `Base building: ${info(one)?.name} of ${b.name} gets something for the kit`); start(b, [one], false); s.set(b.id, { ...s.build(b.id), away: all, held: b.held }); return; }   // one is enough, the others stay at the base
      ctx.log("info", old ? `Base building: ${b.name} was finished with ${b.result.stuck} spots left out, some maybe in the shaft of its grinder, so its crew looks at them once more` : heap ? `Base building: ${b.name} was finished with ${b.result.leftAt.length} helper blocks still standing, so its crew takes those away` : plain ? `Base building: ${b.name} gets colored blocks under the chests by the door of its storage room` : `Base building: ${b.name} has something to build again, so its crew goes on`); start(b, free, false); s.set(b.id, { ...s.build(b.id), away: all });   // the busy ones stay known
    }
    const doneFns = new Set(), told = new Map(), dirs = { north: [0, -1], south: [0, 1], west: [-1, 0], east: [1, 0] };
    // A finished room for villagers belongs to them from then on: the bots stay out and leave what is in it alone.
    // Also when they moved in before anybody noted that it was finished, and have harvested some of it since.
    function handOver(b, project, rooms) {
      const lives = q => botsOf(b.id).some(id => Object.values(live.get(id)?.entities || {}).some(e => e.position && (e.name === "villager" || lib("trade").villagers.isRealisticVillager(live.get(id), e)) && e.position.x > q.x1 && e.position.x < q.x2 + 1 && e.position.z > q.z1 && e.position.z < q.z2 + 1 && e.position.y >= q.y1 && e.position.y < q.y2 + 1));
      const had = s.build(b.id)?.given || [], given = rooms.filter(r => /^(trading|librarians|breeder)$/.test(r.type) && !had.includes(r.g) && (r.done ? project.complete(r.g) : lives(r.box) && project.complete(r.g, true))); if (!given.length) return;
      const l = [...had, ...given.map(r => r.g)]; s.set(b.id, { ...s.build(b.id), given: l }); project.setGiven(l);
      for (const r of given) ctx.log("info", `Base building: ${b.name}: the ${r.name} is ready, villagers can move in. The bots stay out of it now`);
    }
    function decide(b) {
      const site = sites.get(b.id); if (!site || b.kind !== "rooms" || !site.project.seen()) return; const { project, team } = site; paintOver(b, project); if (sites.get(b.id) !== site) return;
      let list = site.rooms = project.rooms(), chests = 0; const off = list.filter(r => !r.done && ((b.later || []).includes(r.type) && !(b.sooner || []).includes(r.g) || !wanted(b, r))); project.setAside(off.map(r => r.g)); list = list.filter(r => !off.includes(r)); for (const r of list) if (r.done && r.type === "storage") chests++;
      const stuck = b.alone ? [] : (site.supplies.last()?.stuck || []).map(x => x.item), short = { ...(team.short || {}) }; short.cannot = [...new Set([...(short.cannot || []), ...stuck])];
      const carried = n => { let c = 0; for (const m of team.carrying.values()) c += m.get(n) || 0; return c; }, stock = n => site.supplies.stock(n) + carried(n);
      const need = new Map(); if (short.cannot.length) for (const x of project.needs()) need.set(x.item, (need.get(x.item) || 0) + x.count); const names = short.cannot; site.cannot = short.cannot = names.filter(n => stock(n) < (need.get(n) ?? 1));   // what lies there by now is missing no more
      project.setAbsent(names.filter(n => !stock(n)));
      // What neither the storage has nor a bot at the build: a room goes on with what comes after it (project.js).
      if (b.alone) { const near = n => { for (const id of team.sites.keys()) if (team.carrying.get(id)?.get(n) > 0) return true; return site.supplies.stock(n) > 0; }; project.setNotHere([...new Set(project.needs().map(n => n.item))].filter(n => !near(n))); }
      if (!b.alone && project.waits() && Date.now() - (site.asked || 0) > 15000) { site.asked = Date.now(); try { site.supplies.order(project, team); } catch {} }   // nobody else asks while only those are left
      // The room at the top stays there until it is done, so that no half finished rooms are left standing about.
      const open = list.filter(r => !r.done && r.left.size), now = site.order?.[0], stay = now && open.find(r => r.g === now.g && !r.waiting);
      if (!site.order || !stay || Date.now() - site.orderAt > 300000) { let l = rank(open, { storage: chests > 0 || storageClose(b), stock, short, ovens: !b.alone || project.stations("furnace").length > 0, bench: !b.alone || project.stations("crafting_table").length > 0, fields: list.filter(r => r.done && r.type === "crops").length }); if (stay) l = [{ ...now }, ...l.filter(x => x.g !== now.g)]; site.order = l; site.orderAt = Date.now(); if (l[0] && l[0].g !== now?.g) ctx.log("info", `Base building: ${b.name}: next comes the ${l[0].name}, because ${l[0].why}`); }
      handOver(b, project, site.rooms);
      project.setOrder(site.order.map(x => x.g), botsOf(b.id).length);
      for (const r of list) { const k = `${b.id}:${r.g}`; if (r.done && !told.has(k)) { told.set(k, true); const room = roomView(b, r); for (const fn of doneFns) try { fn(room); } catch (e) { ctx.log("warn", `Base building: ${e.message}`); } } }
    }
    function* cellsOf(b, box) { const bp = planOf(b), o = originOf(b, bp); for (let y = box.y1; y <= box.y2; y++) for (let z = box.z1; z <= box.z2; z++) for (let x = box.x1; x <= box.x2; x++) { const w = bp.get(x - o.x, y - o.y, z - o.z); if (w) yield [x, y, z, w]; } }
    // Is something left in the shaft of a grinder, or on the way to its stand? Then the room is no use yet, also when the bots gave up on it.
    const inShaft = (pr, type, box, door) => blocksXp({ type, box, door }, [...pr.tempList(), ...pr.behind(), ...pr.inTheWay()]);
    function roomView(b, r) {
      const bp = planOf(b), o = originOf(b, bp), jobs = new Map((bp.areas?.[r.g - 1]?.chests || []).map(c => [`${c.x},${c.y},${c.z}`, c.role]));   // role: what the plan has this chest for (dropoff, bringto, food, trash)
      // A storage room is there for the crew as soon as it is shut and two double chests stand (ready), with what stands of it so far.
      let up = null; if (r.type === "storage" && !r.done) { up = sites.get(b.id)?.project.usable(r.g) || new Set(); }
      let chests = []; for (const [x, y, z, w] of cellsOf(b, r.box)) if (/^(chest|barrel)$/.test(w.name) && (!bp.floors || bp.group[bp.at(x - o.x, y - o.y, z - o.z)] === r.g)) { const role = jobs.get(`${x - o.x},${y - o.y},${z - o.z}`) || (jobs.size ? "storage" : null); chests.push({ x, y, z, name: w.name, facing: w.props.facing, ...(role ? { role, half: w.props.type } : {}) }); }
      const part = c => { const [dx, dz] = { north: [1, 0], east: [0, 1], south: [-1, 0], west: [0, -1] }[c.facing] || [0, 0], k = c.half === "left" ? 1 : c.half === "right" ? -1 : 0; return `${c.x + dx * k},${c.y},${c.z + dz * k}`; };   // the other half, which has to stand too
      const standing = up && chests.filter(c => up.has(`${c.x},${c.y},${c.z}`) && up.has(part(c))), ready = !!standing && standing.length >= 4;
      const pr = sites.get(b.id)?.project, g = r.box, p = bp.doors?.[r.g - 1], door = p ? { x: p.x + o.x, y: p.y + o.y, z: p.z + o.z } : null, put = p => ({ x: p.x + o.x, y: p.y + o.y, z: p.z + o.z }); const shaft = pr?.seen() ? inShaft(pr, r.type, g, door) : !!b.done && !!b.result?.shaft?.includes(r.g); return { build: b.id, dimension: b.dimension ?? null, name: r.name, type: r.type, done: r.done && !shaft, ...((r.done || r.stands) && !shaft ? { stands: true } : {}), ...(ready ? { ready: true, standing } : {}), ...(r.growing ? { growing: true } : {}), box: g, door, chests, ...spotsOf({ type: r.type, box: g, door }, /^(anvil|enchanting)$/.test(r.type) ? cellsOf(b, g) : []), ...spots(bp.areas?.[r.g - 1] || {}, put) };
    }
    const roomsNow = bid => s.builds().filter(b => (bid === undefined || b.id === bid) && b.kind === "rooms" && b.at && planOf(b)).flatMap(b => { const site = sites.get(b.id); return site ? site.project.rooms().map(r => roomView(b, { ...r, done: r.done || !!b.done })) : (planOf(b).areas || []).map((a, k) => { const o = originOf(b, planOf(b)); return roomView(b, { g: k + 1, name: a.name, type: a.kind, done: !!b.done, box: { x1: a.box.x1 + o.x, x2: a.box.x2 + o.x, y1: a.box.y1 + o.y, y2: a.box.y2 + o.y, z1: a.box.z1 + o.z, z2: a.box.z2 + o.z } }); }); });
    // Librarian cells of finished halls: the trapdoor tells where each one is.
    function villagerSpots() {
      const out = []; for (const r of roomsNow()) {
        if (!r.done || !/^(librarians|trading)$/.test(r.type)) continue; const b = s.build(r.build), bp = planOf(b), o = originOf(b, bp), at = (x, y, z) => bp.get(x - o.x, y - o.y, z - o.z);
        for (const [x, y, z, w] of cellsOf(b, r.box)) {
          if (!/_trapdoor$/.test(w.name)) continue; const job = at(x, y - 1, z)?.name; if (job !== "lectern" && job !== "air") continue; const side = /north|south/.test(w.props.facing) ? [[1, 0], [-1, 0]] : [[0, 1], [0, -1]];
          const inward = side.find(([a, c]) => at(x + a * 2, y - 1, z + c * 2)?.name !== "air"); if (!inward) continue; const [a, c] = inward;
          out.push({ id: `${b.id}:${x},${y - 1},${z}`, build: b.id, room: r.type, free: job === "air", dimension: r.dimension, villager: { x: x + a, y: y - 1, z: z + c }, lectern: { x, y: y - 1, z }, stand: { x: x - a, y: y - 1, z: z - c }, supplies: r.chests.map(({ x, y, z }) => ({ x, y, z })) });
        }
      }
      return out;
    }
    shared.building = {
      rooms: roomsNow, villagerSpots, handmade,
      onRoomDone(fn) { doneFns.add(fn); for (const r of roomsNow()) if (r.done) try { fn(r); } catch (e) { ctx.log("warn", `Base building: ${e.message}`); } return () => doneFns.delete(fn); },
      // cells: [[x, y, z]] of a build that another plugin puts something of its own in. The bots of the build leave them alone from then on.
      lend(bid, cells) { const b = s.build(bid); if (!b) return false; const had = new Set((b.lent || []).map(String)), more = cells.map(p => p.map(Math.floor)).filter(p => !had.has(String(p)) && had.add(String(p))); if (!more.length) return true; const l = [...(b.lent || []), ...more]; s.set(b.id, { ...b, lent: l }); sites.get(b.id)?.project.setLent(l); return true; },
      release(id, reason) { if (!s.bots()[id]) return false; stop([id]); ctx.log("info", `Base building: ${info(id)?.name || id} leaves the build${reason ? ` (${reason})` : ""}`); return true; }
    };

    // ---- Bots
    function startRunner(id, afresh = false) {
      halt(id); const bot = live.get(id), bid = s.bots()[id], b = bid && s.build(bid);
      if (!bot || !b || b.done || adding.has(b.id) || lures?.has(id) || paused.has(id) || lending.waiting(id) || closed(b)) return;
      let site; try { site = siteOf(b); } catch (e) { ctx.log("error", `Base building: ${e.message}`); return; } if (!site) return;
      const name = info(id)?.name || `bot ${id}`; overlook(b);   // before it can go anywhere
      const r = createRunner({ bot, id, name: bot.username || name, project: site.project, team: site.team, supplies: site.supplies, goals: ctx.bot.goals,
        settings: () => { const c = s.build(bid) || b; return { ...c, wall: c.plan?.wall || "cobbled_deepslate", noHelpers: c.kind === "proof" }; },
        online: () => info(id)?.state?.status === "online" && !!live.get(id)?.entity,
        notify: (text, kind) => ctx.bots.notify(id, text, kind), log: (level, msg) => { if (level !== "debug") ctx.log(level, `[${name}] Base building: ${msg}`); }, onDone: () => finished(b, bot), onStart: (item, n, price) => { const c = s.build(bid); if (c) s.set(bid, { ...c, startBought: { ...c.startBought, [item]: Math.max(0, (c.startBought?.[item] || 0) + n) }, ...(n > 0 && price > 0 ? { startPrice: { ...c.startPrice, [item]: Math.min(price, c.startPrice?.[item] || price) } } : {}) }); }, storageClose: () => storageClose(b), storageWalk: () => storageClose(b, (s.build(bid) || b).hikeMax), handmade, afresh, lookedOver: () => !!looks.get(bid)?.busy, isBot: n => [...live.values()].some(x => x.username === n) || ctx.bots.list().some(x => x.username === n || x.name === n), rates: pace, orders: () => ordered(bid), travel, home: crews.homeFor(id, bid) });
      runners.set(id, r); r.start();
    }
    const hung = new Map();   // bot -> how often it hung, and until when it isn't started again for that
    // Starts a bot, once its own job waits.
    async function begin(id) { if (await lending.hold(id) && s.bots()[id] && !runners.has(id)) startRunner(id); }
    const lending = createLending({ store: s, away: id => away(id), shared: () => shared, botOf: id => live.get(id), building: id => !!s.bots()[id], stays: id => crews.stays(id), begin: id => { begin(id).catch(e => ctx.log("error", `Base building: ${e.message}`)); }, notify: (id, t, k) => ctx.bots.notify(id, t, k), log: (l, m) => ctx.log(l, `Base building: ${m}`) });
    // Areas can be drawn while bots build: they stop, and go on when the area is gone.
    const shut = new Set();
    // With bots in several threads every build is looked after in one of them.
    const elsewhere = b => { try { return !!shared.otherThreads?.build(b.id); } catch { return false; } }, away = id => { try { return !!shared.otherThreads?.bot(Number(id)); } catch { return false; } };
    // A bot that is to work on a build of this thread but runs in another one comes over first.
    const bring = b => { for (const id of new Set([...botsOf(b.id), ...crews.waiting(b.id)])) if (away(id)) try { shared.otherThreads.bring?.(id, b.id); } catch (e) { ctx.log("warn", `Base building: ${e.message}`); } };
    // What stands at a base is only known once somebody has looked. Its builders do that, but after a restart maybe nobody builds: then
    // no field was harvested and the kit waited for rooms that stood long ago. So any bot that is there looks, and
    // again every few minutes, as nobody follows the changes meanwhile. Also while a builder runs, until the base was seen once: that one
    // may be far off itself. One came out of the waiting world after a restart and left for hoppers and walls that all stood, with ten
    // others at the base.
    const LOOK = 5 * 60000, looks = new Map();
    async function overlook(b) {
      if (b.kind !== "rooms" || !b.at || !b.agreed || b.done || elsewhere(b) || botsOf(b.id).some(id => runners.has(id)) && sites.get(b.id)?.project.seen()) return; const l = looks.get(b.id), t = Date.now(); if (l && (l.busy || t < l.next && l.site === sites.get(b.id))) return;
      const box = boxOf(b), there = !box ? [] : [...live.values()].filter(bot => { const p = bot.entity?.position; return p && (!b.dimension || travel.worldOf(bot) === b.dimension) && Math.hypot(Math.max(box.x1 - p.x, 0, p.x - box.x2), Math.max(box.z1 - p.z, 0, p.z - box.z2)) <= 64; }).slice(0, 4); if (!there.length) return;
      const me = { busy: true, next: 0 }; looks.set(b.id, me);
      try { const site = me.site = siteOf(b); if (!site) return; for (const bot of there) { await site.project.survey(site.project.viewOf(bot)); if (site.project.seen()) break; } site.project.frontier();   // that also ends the time of walls opened for a moment
        if (sites.get(b.id) === site && !botsOf(b.id).some(id => runners.has(id))) decide(s.build(b.id)); }
      catch (e) { ctx.log("warn", `Base building: looking over ${b.name}: ${e.message}`); } finally { me.busy = false; me.next = Date.now() + (sites.get(b.id)?.project.seen() ? LOOK : 20000); }
    }
    ctx.schedule.every(4000, () => {
      for (const b of s.builds()) overlook(b);
      if (shared.otherThreads) for (const b of s.builds()) if (!b.done && !elsewhere(b)) bring(b);
      for (const b of s.builds()) { if (elsewhere(b)) continue; if (!botsOf(b.id).length) { shut.delete(b.id); continue; } const why = closed(b); if (why && !shut.has(b.id)) { shut.add(b.id); for (const id of botsOf(b.id)) halt(id); ctx.log("warn", `Base building: ${b.name} stopped. ${why}`); } else if (!why && shut.delete(b.id)) for (const id of botsOf(b.id)) begin(id); }
      for (const b of s.builds()) if (!b.done && !elsewhere(b) && botsOf(b.id).length) try { decide(b); } catch (e) { ctx.log("warn", `Base building: ${e.message}`); }
      for (const b of s.builds()) { const ids = botsOf(b.id).filter(id => runners.has(id) && live.get(id)?.entity); if (ids.length) track(b.id).tick(ids); }
      // A bot that hangs is started again, as somebody would do by hand. For the same bot not over and over.
      for (const [id, r] of runners) { const what = r.stuck?.(), h = hung.get(id) || { n: 0, until: 0 }; if (!what || Date.now() < h.until) continue; hung.set(id, { n: h.n + 1, until: Date.now() + Math.min(60, 5 * 2 ** (Date.now() - h.until > 3600000 ? 0 : h.n)) * 60000 }); ctx.log("warn", `[${info(id)?.name || id}] Base building: nothing moved for minutes at "${what}", so its work starts again, from its home`); startRunner(id, true); }
      lending.tick().catch(e => ctx.log("warn", `Base building: ${e.message}`));
    });
    ctx.bots.onConnect((bot, b) => {
      if (live.has(b.id) && live.get(b.id) !== bot) halt(b.id);   // 1.1.53: replaced before its "end" came (a changed proxy); the work goes on with the new connection
      live.set(b.id, bot); crews.dress(b.id, bot); lures?.forget(b.id);
      bot.once("end", () => { if (live.get(b.id) === bot) { live.delete(b.id); halt(b.id); } });
      begin(b.id).catch(e => ctx.log("error", `Base building: ${e.message}`));
    });
    shared.jobs = shared.jobs || {};
    shared.jobs.building = {
      label: "Base building", kind: "ongoing", has: id => !!s.bots()[id],
      pause: async id => { paused.add(id); lures?.forget(id); if (halt(id)) await new Promise(res => setTimeout(res, 1000)); },
      resume: id => { paused.delete(id); startRunner(id); },
      // For the Progress page: a build stands still when none of its bots places or digs anything.
      progress: id => {
        const r = runners.get(id), bid = s.bots()[id], b = r && s.build(bid); if (!b) return null; const v = r.view();
        return { n: v.placed + v.dug, on: v.status !== "waiting", fine: v.status === "done", away: v.status === "gathering", doing: track(bid).viewBot(id)?.now?.text || v.detail || v.status, group: { key: `build:${bid}`, name: b.name } };
      },
      requestTrip: id => { const r = runners.get(id); if (!r) return false; r.requestTrip(); return true; },
      dumpTrip: (id, reason) => runners.get(id)?.requestTrip(reason) ?? null,
      // Hungry: a bot on its own hunts on its next trip, nobody has food for it.
      foodTrip: id => crews.alone(id) && !!runners.get(id)?.hungry(),
      keep: (item, id) => !!runners.get(id)?.keeps(item),
      // For the Controller: a bot of a build that only waits for materials can go and get what was asked
      // for. One bot of a team stays, to use what comes in.
      gatherHelper: id => { if (crews.alone(id) || !runners.get(id)?.idle() || !runners.get(id).mayLeave() || shared.controller?.pausedJob?.(id)) return false; const team = botsOf(s.bots()[id]), here = team.filter(x => runners.has(x) && runners.get(x).view().status !== "gathering"); return team.length === 1 || here.length > 1; }
    };
    ctx.bots.addRole?.(b => s.bots()[b.id] ? "building" : null);
    ctx.bots.addStorageBotVeto?.((from, to) => s.bots()[to] ? "That bot is building a base. Stop it on the Base building page first." : null);

    // A crew on its own takes a bot along that looked after another base's storage: that base then picks another one of its own.
    const moves = (b, r) => !!b?.alone && !!r && r.build !== b.id && !!shared.ownStorages?.free;
    const whyNot = (id, b_ = null) => { const b = info(id); if (!b) return "No such bot"; const apart = shared.otherThreads?.refuses?.(id); if (apart) return apart; if (ctx.bots.isStorageBot ? ctx.bots.isStorageBot(id) : id === ctx.bots.storageBotId()) { const r = storageRec(id); if (r && r.build === b_?.id) return "it looks after the storage of this base"; if (r ? !moves(b_, r) : true) return r ? `it looks after the storage of ${r.name}. Give that work to another bot on the Storage page first (choose ${r.name} at the top), or pick another bot` : "it's the storage bot of the main storage. Pick another bot, or give that work to another bot first"; } return s.bots()[id] ? null : lending.look(id).no || null; };
    const missing = b => !planOf(b) ? "Add at least one room first." : !b.at ? "Set the place first." : null;
    // What the first start asks about: the materials, crops in the way, and areas to stay out of.
    const sign = b => `${planOf(b)?.count()}:${JSON.stringify(b.plan)}:${!!b.useBooks}`;
    // A crew on its own: everything is made, from what is mined. What isn't found there (or in the Nether, where the bots may go) stays with the user.
    function onTheirOwn(b, list) {
      if (!handmade) return { stock: [], craft: [], from: [], get: [], you: list, plan: true };
      const nether = !!shared.gathering?.netherTrips && (!botsOf(b.id).length || botsOf(b.id).some(id => shared.gathering.netherTrips(id))), raw = (handmade.forBot?.(() => nether) || handmade).raw(registry(), list), far = raw.filter(r => r.cannot || native(r.item) !== "overworld" && !(nether && native(r.item) === "the_nether") || !(/^(leather|white_wool|feather|string|flint)$/.test(r.item) || (shared.gathering?.canGather?.(r.item, registry()) ?? true))), ids = new Set(raw.map(r => r.item));
      return { stock: [], from: [], craft: list.filter(x => !ids.has(x.item)), get: raw.filter(r => !far.includes(r)), you: far, plan: true };
    }
    function before(b) {
      const bp = planOf(b); if (!bp) throw fail(400, "Add at least one room first."); const site = siteOf(b), sum = new Map();
      if (site?.project.seen()) for (const n of site.project.needs()) sum.set(n.item, (sum.get(n.item) || 0) + n.count); else for (const [k, n] of Object.entries(bp.materials(registry()))) sum.set(k, n);
      const list = [...sum].map(([item, count]) => ({ item, count })), uses = b.alone ? onTheirOwn(b, list) : (site?.supplies || suppliesOf(b.id)).preview(list);
      uses.shop = shopHas(b, uses.you); uses.you = uses.you.filter(x => !uses.shop.includes(x));
      // Crops, as far as the bots in the game can see them now.
      const crops = new Map(), P = site?.project, eyes = P ? [...live.values()].filter(x => x.entity).map(x => P.viewOf(x)) : []; let hidden = 0;
      if (P && b.kind !== "proof") for (const i of P.cells) { const p = P.pos(i), at = eyes.find(e => e(...p)); if (!at) { hidden++; continue; } const d = P.cropAt(at, ...p); if (d) crops.set(d.name, (crops.get(d.name) || 0) + 1); }
      return { uses, alone: !!b.alone, shop: b.shop ? { limit: b.shopLimit, keep: b.shopKeep, ready: !!shared.shop } : null, useBooks: !!b.useBooks, crops: [...crops].map(([item, count]) => ({ item, count })), digCrops: !!b.crops, seen: !!P && !hidden, closed: closed(b) || (botsOf(b.id).length ? null : crowded(b)), agreed: b.agreed === sign(b) };
    }
    function start(b, ids, agreed) {
      const why = missing(b); if (why) throw fail(400, why); if (!Array.isArray(ids) || !ids.length) throw fail(400, "Tick at least one bot");
      const shutOff = closed(b) || (botsOf(b.id).length ? null : crowded(b)); if (shutOff) throw fail(409, shutOff);
      if (b.agreed !== sign(b)) { if (!agreed) throw fail(409, "Look at what the build will use first, then start it."); b = s.set(b.id, { ...b, agreed: sign(b) }); }
      const started = [], refused = [];
      if (b.done) { leftBack(b); closeBook(b);
        b = s.set(b.id, { ...b, done: false, result: null }); sites.delete(b.id); }
      for (const id of ids.map(Number)) {
        let no = whyNot(id, b), from = null; if (!no && b.alone && moves(b, storageRec(id))) { from = shared.ownStorages.free(id, b.id); if (!from.ok) no = from.why; belongs.delete(id); } if (no) { refused.push(`${info(id)?.name || id}: ${no}`); continue; }
        if (from?.was) ctx.bots.notify(id, `Base building: it left ${from.was} and its storage for this base${from.kept ? `. Another bot of ${from.was} takes over the storage there` : ""}`, "info");
        if (b.alone) try { shared.autoeat?.switchOn?.(id, "it lives on its own at a build now"); } catch (e) { ctx.log("warn", `Base building: ${e.message}`); }   // nobody else feeds it, and it never goes to storage for food
        halt(id); const { waits = [] } = s.bots()[id] || s.lent()[id] ? {} : lending.look(id); lending.lend(id, waits); s.setBot(id, b.id); started.push(id);
        if (waits.length || s.lent()[id]) { ctx.bots.notify(id, `Base building: its own job waits until the build is done`, "info"); begin(id).catch(e => ctx.log("error", `Base building: ${e.message}`)); }
        else if (shared.controller?.hold?.(id, "building")) { paused.add(id); ctx.bots.notify(id, "Base building: starts when the current request is done", "info"); } else startRunner(id);
      }
      if (started.length && b.crew) s.set(b.id, { ...s.build(b.id), crew: null, held: null });
      if (started.length) { ctx.bots.rolesChanged?.(); ctx.log("info", `Base building: ${started.length} bots started on ${b.name}`); }
      if (!started.length) throw fail(409, refused.join(". ")); return { started: started.length, refused };
    }
    function stop(ids) { for (const id of ids) { crews.leave(id); s.setBot(id, null); paused.delete(id); halt(id); lures?.forget(id); ctx.bots.notify(id, "Base building stopped", "info"); } ctx.bots.rolesChanged?.(); }

    // ---- New bots for a build (src/crew.js)
    const near = (b, bot) => { const box = boxOf(b), p = bot.entity?.position; return !!box && !!p && (!b.dimension || travel.worldOf(bot) === b.dimension) && Math.hypot(Math.max(box.x1 - p.x, 0, p.x - box.x2 - 1), Math.max(box.y1 - p.y, 0, p.y - box.y2 - 1), Math.max(box.z1 - p.z, 0, p.z - box.z2 - 1)) <= 24; };
    // The potatoes and carrots that crews on their own still have to plant: nobody eats or sells those (starts.js).
    const planting = b => { const n = new Map(); if (b?.alone && !b.done) for (const x of sites.get(b.id)?.project.needs() || []) if (starts.isStart(x.item)) n.set(x.item, (n.get(x.item) || 0) + x.count); return [...n].map(([item, count]) => ({ item, count })); };
    let plantsAt = 0, plantSet = new Set(); const toPlant = () => { if (Date.now() - plantsAt > 5000) { plantsAt = Date.now(); plantSet = new Set(s.builds().flatMap(b => planting(b).map(x => x.item))); } return plantSet; };
    const crews = createCrews({ toPlant, rooms: b => roomsNow(b.id), whyNot, elsewhere: bid => elsewhere({ id: Number(bid) }), storageOf: crewStorage, store: s, ctx, live, travel, lib, goals: ctx.bot?.goals, siteOf, box: boxOf, near, start, landed: b => !planOf(b)?.middle || !!siteOf(b)?.team.landed, way: b => planOf(b)?.entrance ? b.at : null, settings: id => s.build(s.bots()[id]) || store.DEFAULTS,
      ready: (b, agreed) => { const why = missing(b) || closed(b) || (botsOf(b.id).length ? null : crowded(b)); if (why) throw fail(409, why); if (b.done) throw fail(409, "That build is finished already."); if (b.agreed !== sign(b) && !agreed) throw fail(409, "Look at what the build will use first, then start it."); } });
    // Only a few spots are left, so not every bot is needed any more.
    const ending = bid => { const p = sites.get(bid)?.project; return !!p?.seen() && p.left() + p.holes() <= 20; };
    // For other plugins: which bots are a crew on its own, and what it lacks. ending: hardly anything is left to build.
    shared.building = { ...(shared.building || {}), planting: bid => planting(s.build(bid)), planAt: (bid, x, y, z) => { const b = s.build(bid), bp = b?.at && planOf(b); if (!bp) return null; const q = originOf(b, bp); return bp.get(x - q.x, y - q.y, z - q.z)?.name || null; }, crew: Object.assign(bid => { const b = s.build(bid); return b && { id: b.id, name: b.name, alone: !!b.alone, dimension: b.dimension || null, bots: botsOf(b.id), ending: !b.done && ending(b.id), short: sites.get(b.id)?.team.short || null }; }, { keepAlone: id => crews.keepAlone(id), saveHome: (id, io) => crews.saveHome(Number(id), io), toRoom: (id, io) => crews.toRoom(Number(id), io), aloneBot: id => crews.alone(id) }) };
    // The endermite over its Enderman grinder (src/lure.js).
    lures = createLures({ ctx, store: s, live, shared: () => shared, info, botsOf, planOf, originOf, rooms: bid => roomsNow(bid), whyNot, elsewhere, left, busy: bid => adding.has(bid), near, ending, halt, go: id => startRunner(id), replan, style: b => planner.styleOf(planner.known(b.plan, registry()), registry()), worldOf: travel.worldOf, waits: module.exports._waits });
    shared.jobs["enderman-lure"] = lures.job; ctx.schedule.every(5000, () => lures.round());
    for (const [id, bot] of live) crews.dress(id, bot);
    ctx.schedule.every(60000, () => { for (const b of s.builds()) try { grow(b); wake(s.build(b.id)); } catch (e) { ctx.log("warn", `Base building: ${e.message}`); } });
    ctx.schedule.every(3000, () => { try { crews.tick(); } catch (e) { ctx.log("error", `Base building: new bots: ${e.message}`); } });

    ctx.schedule.every(120000, () => { saveTracks(); saveUnmet(); });

    // ---- Page
    const seen = new Map();
    function buildView(b) {
      const bp = planOf(b), site = sites.get(b.id), at = seen.get(b.id);
      let prog = null; if (site) { if (at && Date.now() - at.t < 2500) prog = at.p; else { prog = site.project.progress(); seen.set(b.id, { t: Date.now(), p: prog }); } }
      const { plan, ...rest } = b, r = bp?.report;
      return { ...rest, lure: lures.view(b), ...(rest.result ? { result: { ...rest.result, extras: undefined, dim: undefined } } : {}), plan, crew: crews.view(b.id), missing: missing(b), closed: closed(b) || (b.done || botsOf(b.id).length ? null : crowded(b)), byHand: bp && b.kind === "file" ? designs_.byHand(bp, b.at) : [], bots: botsOf(b.id), progress: prog, waiting: site ? b.alone ? ownWaits(site) : site.supplies.last() : null, market: shopView(b), order: orderView(b, site), villagers: (b.given || []).map(g => bp?.areas?.[g - 1]).filter(Boolean).map(a => a.name), loaded: loadedView(b, bp), leftover: site ? site.team.leftover : 0, strays: strayView(site ? site.project.doubtful() : b.result?.strays),
        size: bp ? { x: bp.sx, y: bp.sy, z: bp.sz, blocks: bp.blockCount ??= bp.count() } : null, parts: (bp?.groups || []).map(g => ({ name: g.name, notes: g.notes })),
        proof: r ? { off: !!r.off, lights: Array.isArray(r.lights) ? r.lights.length : r.lights || 0, slabs: Array.isArray(r.capped) ? r.capped.length : r.capped || 0, unsafe: r.unsafe?.length || 0, landings: r.landings ? r.landings.length : null } : null };
    }
    // Who does what, and what is open. All of it is known already: nothing here goes through the plan or the world.
    function tasksView(b) {
      const t = track(b.id), site = sites.get(b.id), ids = botsOf(b.id), nameOf = id => info(id)?.name || `bot ${id}`, turn = (site?.order || []).map(x => x.g), work = site?.project.seen() ? site.project.openWork() : [], bots = [];
      const roomOf = g => g ? (site?.rooms || []).find(r => r.g === g)?.name || planOf(b)?.groups?.[g]?.name || b.name : planOf(b)?.groups?.[0]?.name || b.name;
      const steps = g => work.filter(w => w.g === g).sort((x, y) => x.phase - y.phase);
      for (const id of ids) {
        const v = t.viewBot(id, (w => w && w.status !== "building" ? w.detail : undefined)(runners.get(id)?.view())), on = v?.now; let next = v?.next || "";
        // Not said by the bot itself: what is left in its room, or the room that comes first.
        if (!next && v) { const more = on?.room ? steps(on.g).find(w => on.phase !== null && w.phase > on.phase) : null, room = turn.find(g => !on?.room || g !== on.g); next = more ? `${WORK[more.phase] || "building"} the ${roomOf(on.g)}` : room !== undefined ? `the ${roomOf(room)}` : ""; if (next && on && !on.room) next = `back to work: ${next}`; }
        bots.push({ id, name: nameOf(id), working: runners.has(id), ...(v || { now: null, wait: null, before: [], hour: null, day: null }), next });
      }
      const no = new Set(site?.cannot || []), list = [...new Set([...turn, ...work.map(w => w.g)])].map(g => {
        const l = steps(g), r = (site?.rooms || []).find(x => x.g === g); if (!l.length) return null; const here = bots.filter(x => x.now?.room && x.now.g === g && !x.wait);
        return { name: g || b.kind === "rooms" ? roomOf(g) : b.name, first: g === turn[0], bots: here.map(x => x.name), later: !!r?.aside, open: l.map(w => ({ what: REST[w.phase] || "", left: w.left, bots: here.filter(x => x.now.phase === w.phase).map(x => x.name) })),
          waits: r ? [...r.left].filter(([n]) => no.has(n)).slice(0, 6).map(([item, count]) => ({ item, count })) : [] };
      }).filter(Boolean);
      return { at: Date.now(), bots, rooms: list, helpers: site ? site.project.tempCount() : 0, tidying: bots.filter(x => x.now && !x.now.room && /helper blocks/.test(x.now.text)).map(x => x.name), stats: (({ bots: _, ...x }) => x)(t.stats(ids)) };
    }
    const orderView = (b, site) => !b.done && site?.order ? site.order.slice(0, 40).map(x => ({ name: x.name, why: x.why })) : null;
    // What stays loaded while somebody stands in the middle of the base. The server says how far that is.
    function loadedView(b, bp) {
      if (!bp || b.kind !== "rooms" || !bp.areas?.length) return null; const mid = [bp.sx / 2, bp.sz / 2], real = botsOf(b.id).map(id => Number(live.get(id)?.game?.simulationDistance ?? live.get(id)?.game?.serverViewDistance)).filter(n => n > 0), chunks = real.length ? Math.min(...real) : b.plan.loaded || 8, reach = chunks * 16;
      const out = bp.areas.filter(a => Math.max(Math.abs(a.box.x1 - mid[0]), Math.abs(a.box.x2 + 1 - mid[0]), Math.abs(a.box.z1 - mid[1]), Math.abs(a.box.z2 + 1 - mid[1])) > reach).map(a => a.name); return { chunks, server: real.length > 0, outside: out };
    }
    const spot = p => ({ x: Math.floor(p.x), y: Math.floor(p.y + 0.4), z: Math.floor(p.z) });
    const view = () => ({ builds: s.builds().map(buildView), designs: designs.list(), plugins: { storage: !!shared.storage?.sources, crafting: !!shared.crafting?.request, gathering: !!shared.gathering?.collect || !!shared.controller?.supply }, accounts: !ctx.bots.newAccount ? "old" : ctx.bots.canMakeAccounts() ? "ready" : "password",
      bots: ctx.bots.list().map(b => { const bot = live.get(b.id), bid = s.bots()[b.id] || null; return { id: b.id, name: b.name, status: b.state?.status || "offline", build: bid, paused: paused.has(b.id) || lending.waiting(b.id), lends: (n => n.length ? n.map(x => shared.jobs[x]?.label || x).join(" and ") : bid ? null : lending.look(b.id).text || null)(lending.jobs(b.id)), why: bid ? null : whyNot(b.id, { id: null, alone: true }), keeps: !bid && ctx.bots.isStorageBot?.(b.id) && storageRec(b.id)?.name || null, work: runners.get(b.id)?.view() || null, home: (h => h && (h.at ? "build" : h.refused ? "none" : "soon"))(s.homes()[b.id]), world: bot?.entity ? travel.worldOf(bot) : null, position: bot?.entity ? spot(bot.entity.position) : null }; }) });
    const handle = fn => async (req, res) => { try { const result = await fn(req); res.json({ ...view(), ...(result !== undefined ? { result } : {}) }); } catch (e) { if (!e.status) ctx.log("error", `Base building page: ${e.message}`); res.status(e.status || 500).json({ error: e.message }); } };
    const buildOf = req => { const b = s.build(req.params.bid); if (!b) throw fail(404, "No such build"); return b; };
    const idle = b => { if (botsOf(b.id).length) throw fail(409, "Bots are working on that build. Stop them first."); return b; };
    const botOf = req => { const bot = live.get(Number(req.body?.bot)); if (!bot?.entity) throw fail(409, "That bot isn't in the game"); return bot; };
    function create(v, source) {
      const b = s.add(store.validate(v, { ...store.DEFAULTS, ...v }, registry())); if (source) s.savePlan(b.id, "source", source);
      try { draw(b); } catch (e) { s.remove(b.id); throw e; } return { id: b.id };
    }
    // Another room for a base that stands or is being built. Nothing that is there already moves; its bots go on by themselves.
    // Also for other parts of the program: addRoom(build id, { type, options }) -> { name, blocks, materials }. try: only say what it would take.
    async function addRoom(bid, room, { try: only = false } = {}) {
      const b = s.build(bid), had = b && planOf(b); if (!b) throw fail(404, "No such build"); if (b.kind !== "rooms" || !had) throw fail(400, "A room can only be added to a base made of rooms"); if (adding.has(b.id)) throw fail(409, "A room is being added to that base right now");
      const made = planner.addRoom(had, room, b.plan, registry(), b.turn), before = had.materials(registry()), materials = Object.entries(made.bp.materials(registry())).map(([item, n]) => ({ item, count: n - (before[item] || 0) })).filter(x => x.count > 0).sort((x, y) => y.count - x.count);
      const answer = { name: ROOMS[made.room.type].label, blocks: made.bp.count() - had.count(), materials }; if (only) return answer;
      // sooner: this one was asked for, so it's built even when rooms of its kind wait (later).
      await replan(b, had, made.bp, n => ({ sooner: [...(b.sooner || []), made.bp.groups.length - 1], plan: { ...b.plan, rooms: [...(n.plan.rooms || []), made.room] } }));
      ctx.log("info", `Base building: ${b.name} gets another room: ${answer.name}, ${answer.blocks} blocks`); return answer;
    }
    // A plan with more in it than the one that stands or is being built: the bots stop for a moment and go on with this one.
    async function replan(b, had, bp, change = () => ({})) {
      const box = plan => { const o = originOf(b, plan); return { x1: o.x, y1: o.y, z1: o.z, x2: o.x + plan.sx - 1, y2: o.y + plan.sy - 1, z2: o.z + plan.sz - 1 }; }, why = b.at && closed(b, box(bp)); if (why) throw fail(409, why);
      const ids = botsOf(b.id).filter(id => runners.has(id)), was = b.agreed === sign(b); adding.add(b.id);
      try {
        for (const id of ids) halt(id); if (ids.length) await new Promise(res => setTimeout(res, 1000));
        const site = sites.get(b.id); if (site) s.setTemps(b.id, site.project.tempList());
        const stood = s.stood(b.id); if (stood && b.at) s.setStood(b.id, regrown(stood, box(had), box(bp)));
        s.savePlan(b.id, "final", bp); plans.set(b.id, bp); sites.delete(b.id); seen.delete(b.id);
        if (b.done) { leftBack(b); closeBook(b); } const now = s.build(b.id), n = { ...now, done: false, result: null, ...change(now) }; if (was) n.agreed = sign(n); s.set(b.id, n);
      } finally { adding.delete(b.id); for (const id of ids) if (s.bots()[id] === b.id) startRunner(id); }
    }
    const adding = new Set(); shared.building.addRoom = addRoom;
    const http = ctx.http;
    http.get("/building", handle(() => undefined));
    http.get("/building/options", (req, res) => { const reg = registry(); res.json({ rooms: Object.fromEntries(Object.entries(ROOMS).map(([k, r]) => [k, { label: r.label, about: r.about, options: r.options, only: r.only, not: r.not }])), defaults: planner.DEFAULTS, lamps: planner.LAMPS, woods: reg.blocksArray.filter(b => /_fence$/.test(b.name) && !/nether_brick/.test(b.name)).map(b => b.name.replace("_fence", "")), walls: reg.blocksArray.map(b => b.name).filter(n => planner.wallOk(n, reg)) }); });
    http.post("/building/builds", handle(req => { const b = req.body || {}; return create({ name: b.name || `Base ${s.builds().length + 1}`, kind: "rooms", plan: planner.validate(b.plan || {}, planner.DEFAULTS, registry()) }); }));
    http.put("/building/builds/:bid", handle(req => {
      const b = buildOf(req), v = store.validate(req.body || {}, b, registry()), same = k => JSON.stringify(v[k]) === JSON.stringify(b[k]), clean = p => JSON.stringify(planner.known(p, registry())), samePlan = same("plan") || (b.kind === "rooms" && clean(v.plan) === clean(b.plan)),   // a choice that came with a newer version is no reason to plan a base anew
        redraw = !samePlan || !same("turn") || !same("proofFile"), move = !same("at") || !same("clear") || !same("crops") || !same("name");
      if (redraw || !same("at") || !same("clear") || !same("crops")) idle(b);
      if (redraw || !same("at")) { if (s.temps(b.id).length && b.at) throw fail(409, "Helper blocks of this build still stand. Let the bots finish it, or delete it and start a new one."); v.done = false; v.result = null; v.given = []; v.lent = []; }
      if (redraw) v.sooner = [];
      if (!same("at")) v.dimension = null;   // typed in: the bots find out which world it is
      const n = s.set(b.id, v); if (redraw) { try { draw(n); } catch (e) { s.set(b.id, b); draw(b); throw e; } } else if (move && !botsOf(b.id).length) sites.delete(b.id);
    }));
    http.post("/building/builds/:bid/everything", handle(req => {   // the rooms already on the list stay, what is missing is added
      const b = idle(buildOf(req)); if (b.kind !== "rooms") throw fail(400, "That build comes from a file"); if (s.temps(b.id).length && b.at) throw fail(409, "Helper blocks of this build still stand. Let the bots finish it first.");
      const have = b.plan.rooms || [], count = t => have.filter(r => r.type === t).length, seen = {}, more = planner.everything(b.plan.site || planner.DEFAULTS.site, wants.unwanted(s.get, traders(b), sold(b)), planner.known(b.plan, registry()).floors).filter(r => (seen[r.type] = (seen[r.type] || 0) + 1) > count(r.type));
      if (b.done) { leftBack(b); closeBook(b); }
      const n = s.set(b.id, store.validate({ plan: { rooms: have.concat(more) } }, { ...b, done: false, result: null, given: [], lent: [] }, registry())); try { draw(n); } catch (e) { s.set(b.id, b); draw(b); throw e; } return { added: more.length, left: wants.farms(s.get, traders(b), sold(b)).filter(x => !x.wanted && !count(x.type)).map(x => ({ label: x.label, items: x.items })) };
    }));
    http.post("/building/builds/:bid/room", handle(req => addRoom(buildOf(req).id, { type: req.body?.type, options: req.body?.options || {} }, { try: !!req.body?.try })));
    http.post("/building/builds/:bid/endermite", handle(async req => { const b = buildOf(req); if (req.body?.room) { if (adding.has(b.id)) throw fail(409, "Its plan is being changed right now"); await lures.addRoom(b, true); } else lures.again(b.id); }));
    http.delete("/building/builds/:bid", handle(req => { const b = idle(buildOf(req)); lures.stop(b.id); crews.forget(b.id); trackers.delete(b.id); lists.delete(b.id); s.remove(b.id); plans.delete(b.id); sites.delete(b.id); }));
    http.post("/building/builds/:bid/here", handle(req => { const b = idle(buildOf(req)); if (s.temps(b.id).length && b.at) throw fail(409, "Helper blocks of this build still stand at the old place."); const bot = botOf(req); s.set(b.id, { ...b, at: spot(bot.entity.position), dimension: travel.worldOf(bot), done: false, result: null }); sites.delete(b.id); return ground(s.build(b.id), bot); }));
    http.post("/building/builds/:bid/start", handle(req => start(buildOf(req), req.body?.bots, !!req.body?.agreed)));
    http.get("/building/builds/:bid/tasks", (req, res) => { try { res.json(tasksView(buildOf(req))); } catch (e) { if (!e.status) ctx.log("error", `Base building page: ${e.message}`); res.status(e.status || 500).json({ error: e.message }); } });
    http.get("/building/builds/:bid/unmet", (req, res) => { try { res.json(unmetView(buildOf(req))); } catch (e) { if (!e.status) ctx.log("error", `Base building page: ${e.message}`); res.status(e.status || 500).json({ error: e.message }); } });
    http.get("/building/builds/:bid/before", (req, res) => { try { res.json(before(buildOf(req))); } catch (e) { if (!e.status) ctx.log("error", `Base building page: ${e.message}`); res.status(e.status || 500).json({ error: e.message }); } });
    // Everything at a build that its plan doesn't have, and the spots mobs can spawn in. Seen just now when a bot is there, else as it was when the build was finished.
    http.get("/building/builds/:bid/extras", async (req, res) => { try { res.json(await extrasView(buildOf(req))); } catch (e) { if (!e.status) ctx.log("error", `Base building page: ${e.message}`); res.status(e.status || 500).json({ error: e.message }); } });
    http.post("/building/builds/:bid/extras/take", async (req, res) => { try { res.json({ result: await take(buildOf(req), req.body?.at) }); } catch (e) { if (!e.status) ctx.log("error", `Base building page: ${e.message}`); res.status(e.status || 500).json({ error: e.message }); } });
    http.post("/building/builds/:bid/stop", handle(req => { const b = buildOf(req), only = req.body?.bots; if (!only) crews.stop(b.id); stop(botsOf(b.id).filter(id => !only || only.map(Number).includes(id))); }));
    http.post("/building/builds/:bid/retry", handle(req => { const site = sites.get(buildOf(req).id); if (!site) throw fail(409, "Start a bot on it first"); const t = site.team; for (const p of t.left || []) site.project.addTemp(...p); t.left = []; t.leftover = 0; return { again: site.project.retry() }; }));
    // Blocks around a build nobody can tell whose they are: { take: true } makes them helper blocks to take away, else they stay.
    http.post("/building/builds/:bid/strays", handle(req => {
      const b = buildOf(req), site = sites.get(b.id), take = !!req.body?.take; if (site && !b.done) return { count: site.project.settle(take) };
      const l = b.result?.strays || []; if (!l.length) throw fail(409, "There are none"); if (take) s.setTemps(b.id, [...s.temps(b.id), ...l.map(x => x.at)]); s.set(b.id, { ...b, result: { ...b.result, strays: [] } }); return { count: l.length, start: take };
    }));
    http.post("/building/builds/:bid/crew", handle(req => {
      let b = buildOf(req); const { lead, count, bots, moveHomes, homesHere, homeHere, agreed } = req.body || {}, bot = live.get(Number(lead));
      if (!b.dimension && bot?.entity && near(b, bot)) b = s.set(b.id, { ...b, dimension: travel.worldOf(bot) });
      crews.begin(b, { lead, count: count || 0, bots, move: !!moveHomes, here: !!homesHere, home: !!homeHere, agreed: !!agreed });
    }));
    http.post("/building/builds/:bid/crew/stop", handle(req => { crews.stop(buildOf(req).id); }));
    // Its home is somewhere else now, or gone: the bot goes back to the usual rule.
    http.post("/building/bots/:id/home/forget", handle(req => { crews.mark(Number(req.params.id), null); }));
    http.post("/building/bots/:id/stop", handle(req => { stop([Number(req.params.id)]); }));
    http.get("/building/builds/:bid/materials", (req, res) => { try {
      const b = buildOf(req), bp = planOf(b); if (!bp) return res.json({ items: [] }); const site = sites.get(b.id), left = new Map(); if (site?.project.seen()) for (const n of site.project.needs()) left.set(n.item, (left.get(n.item) || 0) + n.count);
      const sup = site?.supplies || suppliesOf(b.id), all = bp.materials(registry());
      res.json({ items: Object.entries(all).map(([item, count]) => ({ item, count, left: site?.project.seen() ? left.get(item) || 0 : count, stock: shared.storage ? sup.inStorage(item) : null })).sort((x, y) => y.count - x.count) });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); } });
    // One layer of the plan for the picture: names, and one number per cell (0: nothing planned).
    http.get("/building/builds/:bid/layer/:y", (req, res) => { try {
      const b = buildOf(req), bp = planOf(b); if (!bp) throw fail(404, "No plan yet"); const y = Math.max(0, Math.min(bp.sy - 1, Number(req.params.y) || 0)), n = bp.sx * bp.sz, used = new Map([[0, 0]]), names = [null], cells = new Array(n);
      for (let k = 0; k < n; k++) { const c = bp.cells[y * n + k]; if (!used.has(c)) { used.set(c, names.length); names.push(bp.palette[c]?.name || "air"); } cells[k] = used.get(c); }
      res.json({ y, sx: bp.sx, sz: bp.sz, sy: bp.sy, names, cells, entrance: bp.entrance || null });
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); } });
    async function sent(req) { const parts = []; let size = 0; for await (const c of req) { size += c.length; if (size > 32 * 1024 * 1024) throw fail(413, "That file is over 32 MB"); parts.push(c); } if (!size) throw fail(400, "That file is empty"); return Buffer.concat(parts); }
    const knows = bp => { const unknown = [...new Set(bp.palette.filter((p, i) => i > 1 && !registry().blocksByName[p.name]).map(p => p.name))]; if (unknown.length) throw fail(400, `This game version doesn't know: ${unknown.slice(0, 5).join(", ")}`); return bp; };
    // Saved designs: planning one makes a build without a place or bots, so nothing goes up until somebody starts it.
    http.post("/building/designs", handle(async req => { const file = designs.save(req.query.name, await sent(req)); ctx.log("info", `Base building: saved the design file ${file}`); return { file }; }));
    http.post("/building/designs/plan", handle(req => { const { bp, info } = designs.load(String(req.body?.id || "")); return create({ name: info.title.slice(0, 40), kind: "file", file: info.id, proofFile: info.proof, design: info }, knows(bp)); }));
    http.post("/building/designs/remove", handle(req => { designs.remove(String(req.body?.id || "")); }));
    http.post("/building/files", handle(async req => {
      const data = await sent(req), file = String(req.query.name || "schematic").slice(0, 120), bp = knows(files.read(data, file));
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
  _handmade(x) { handmade = x; },   // for tests
  shutdown() { stopAll(); }
};
