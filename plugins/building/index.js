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
const lib = require("./src/core-lib");
const { createTravel, native } = require("./src/travel");
const { createCrews } = require("./src/crew");
const { createPace } = require("./src/shop");
const zones = require("./src/zones");
const spawn = require("./src/spawn");
const { rank } = require("./src/order");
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
    stopAll = () => { for (const id of [...runners.keys()]) halt(id); };

    // How long getting things really takes, for the choice between gathering and buying.
    const pace = createPace({ get: () => { try { return JSON.parse(ctx.db.prepare("SELECT value FROM settings WHERE key='building_pace'").get()?.value || "null"); } catch { return null; } }, put: v => ctx.db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('building_pace',?)").run(JSON.stringify(v)) });
    // What the shop sells of a list, for the page.
    function shopHas(b, list) { const shop = b.shop && shared.shop; if (!shop?.state?.().ok) return []; const stock = new Set(shop.items("buy")); return list.filter(x => stock.has(x.item)); }
    const shopView = b => { if (!b.shop) return { on: false, ready: !!shared.shop }; const l = shared.shop?.ledger(`building:${b.id}`) || {}, team = sites.get(b.id)?.team, st = shared.shop?.state?.(); return { on: true, ready: !!shared.shop, why: team?.shopWhy || (st && !st.ok && st.code !== "unread" ? st.why : null), spent: l.spent || 0, earned: l.earned || 0, last: (l.last || []).slice(0, 5), notes: [...(team?.shopNotes?.values() || [])].sort((a, c) => c.at - a.at).slice(0, 30).map(({ item, way, why }) => ({ item, way, why })) }; };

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
      const site = { project, temps: s.temps(b.id), supplies: suppliesOf(b.id), team: { carrying: new Map(), sites: new Map(), planning: new Set(), away: new Map(), tried: new Map(), holes: new Map(), paths: new Map(), tidy: new Map(), blind: { ok: 0, bad: 0 }, leftover: 0, coming: () => crews.coming(b.id), size: () => Math.max(1, botsOf(b.id).filter(id => runners.has(id)).length) } };
      sites.set(b.id, site); return site;
    }
    // The storage a bot may use: the main one, or for a crew on its own the one in its own base, once that stands.
    const crewStorage = id => { try { return shared.storages?.of?.(id) || null; } catch { return null; } };
    const suppliesOf = bid => createSupplies({ shared: () => { const b = s.build(bid); if (!b?.alone) return globalThis.TorikBotShared || {}; const id = botsOf(bid)[0]; return { storage: id ? crewStorage(id) : null, gathering: shared.gathering }; }, registry: registry(), log: ctx.log, useBooks: () => !!s.build(bid)?.useBooks, reach: () => reach(bid) });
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
    function closed(b) {
      const box = boxOf(b); if (!box) return null; const [low, high] = b.kind === "rooms" && b.plan.site === "end" ? [0, 255] : [-64, 319];
      if (box.y1 < low || box.y2 > high) return `This build is ${box.y2 - box.y1 + 1} blocks high and doesn't fit there. ${box.y1 < low ? `Set the place at least ${low - box.y1} blocks higher` : `Set the place at least ${box.y2 - high} blocks lower`}.`;
      const hit = zones.overlaps(areas(), box, b.kind === "proof"); if (!hit.length) return null;
      return `This build reaches into ${[...new Set(hit.map(a => a.name))].slice(0, 4).join(", ")}, where bots may not dig or place. Move the build${b.kind === "proof" ? "" : ` at least ${zones.MARGIN + 1} blocks away from it`}.`;
    }
    // Is storage close enough to walk between it and the build?
    function storageClose(b, most) {
      const box = boxOf(b), n = s.build(b.id) || b, max = most ?? n.walkMax; if (n.alone) return !!crewStorage(botsOf(b.id)[0]); if (!box || (b.dimension && b.dimension !== travel.storageWorld())) return false;
      return chests().some(c => Math.hypot(Math.max(box.x1 - c.x, 0, c.x - box.x2), Math.max(box.y1 - c.y, 0, c.y - box.y2), Math.max(box.z1 - c.z, 0, c.z - box.z2)) <= max);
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

    // ---- Rooms: the bots decide which comes next, and other plugins hear when one is done
    const doneFns = new Set(), told = new Map(), dirs = { north: [0, -1], south: [0, 1], west: [-1, 0], east: [1, 0] };
    function decide(b) {
      const site = sites.get(b.id); if (!site || b.kind !== "rooms" || !site.project.seen()) return; const { project, team } = site;
      const list = project.rooms(); let chests = 0; for (const r of list) if (r.done && r.type === "storage") chests++;
      const stuck = (site.supplies.last()?.stuck || []).map(x => x.item), short = { ...(team.short || {}) }; short.cannot = [...new Set([...(short.cannot || []), ...stuck])];
      const carried = n => { let c = 0; for (const m of team.carrying.values()) c += m.get(n) || 0; return c; }, stock = n => site.supplies.stock(n) + carried(n);
      project.setAbsent(short.cannot.filter(n => !stock(n)));
      if (project.waits() && Date.now() - (site.asked || 0) > 15000) { site.asked = Date.now(); try { site.supplies.order(project, team); } catch {} }   // nobody else asks while only those are left
      // The room at the top stays there until it is done, so that no half finished rooms are left standing about.
      const open = list.filter(r => !r.done && r.left.size), now = site.order?.[0], stay = now && open.find(r => r.g === now.g && !r.waiting);
      if (!site.order || !stay || Date.now() - site.orderAt > 300000) { let l = rank(open, { storage: chests > 0 || storageClose(b), stock, short }); if (stay) l = [{ ...now }, ...l.filter(x => x.g !== now.g)]; site.order = l; site.orderAt = Date.now(); if (l[0] && l[0].g !== now?.g) ctx.log("info", `Base building: ${b.name}: next comes the ${l[0].name}, because ${l[0].why}`); }
      project.setOrder(site.order.map(x => x.g), botsOf(b.id).length);
      for (const r of list) { const k = `${b.id}:${r.g}`; if (r.done && !told.has(k)) { told.set(k, true); const room = roomView(b, r); for (const fn of doneFns) try { fn(room); } catch (e) { ctx.log("warn", `Base building: ${e.message}`); } } }
    }
    function* cellsOf(b, box) { const bp = planOf(b), o = originOf(b, bp); for (let y = box.y1; y <= box.y2; y++) for (let z = box.z1; z <= box.z2; z++) for (let x = box.x1; x <= box.x2; x++) { const w = bp.get(x - o.x, y - o.y, z - o.z); if (w) yield [x, y, z, w]; } }
    function roomView(b, r) {
      const chests = []; for (const [x, y, z, w] of cellsOf(b, r.box)) if (/^(chest|barrel)$/.test(w.name)) chests.push({ x, y, z, name: w.name, facing: w.props.facing });
      const bp = planOf(b), o = originOf(b, bp), g = r.box, door = bp.doors?.[r.g - 1]; return { build: b.id, dimension: b.dimension ?? null, name: r.name, type: r.type, done: r.done, box: g, door: door ? { x: door.x + o.x, y: door.y + o.y, z: door.z + o.z } : null, chests };
    }
    const roomsNow = bid => s.builds().filter(b => (bid === undefined || b.id === bid) && b.kind === "rooms" && b.at && planOf(b)).flatMap(b => { const site = sites.get(b.id); return site ? site.project.rooms().map(r => roomView(b, { ...r, done: r.done || !!b.done })) : (planOf(b).areas || []).map((a, k) => { const o = originOf(b, planOf(b)); return roomView(b, { g: k + 1, name: a.name, type: a.kind, done: !!b.done, box: { x1: a.box.x1 + o.x, x2: a.box.x2 + o.x, y1: a.box.y1 + o.y, y2: a.box.y2 + o.y, z1: a.box.z1 + o.z, z2: a.box.z2 + o.z } }); }); });
    // Librarian cells of finished halls: the trapdoor tells where each one is.
    function villagerSpots() {
      const out = []; for (const r of roomsNow()) {
        if (!r.done || !/^(librarians|trading)$/.test(r.type)) continue; const b = s.build(r.build), bp = planOf(b), o = originOf(b, bp), at = (x, y, z) => bp.get(x - o.x, y - o.y, z - o.z);
        for (const [x, y, z, w] of cellsOf(b, r.box)) {
          if (!/_trapdoor$/.test(w.name)) continue; const job = at(x, y - 1, z)?.name; if (job !== "lectern" && job !== "air") continue; const side = /north|south/.test(w.props.facing) ? [[1, 0], [-1, 0]] : [[0, 1], [0, -1]];
          const inward = side.find(([a, c]) => at(x + a * 2, y - 1, z + c * 2)?.name !== "air"); if (!inward) continue; const [a, c] = inward;
          out.push({ id: `${b.id}:${x},${y - 1},${z}`, build: b.id, dimension: r.dimension, villager: { x: x + a, y: y - 1, z: z + c }, lectern: { x, y: y - 1, z }, stand: { x: x - a, y: y - 1, z: z - c }, supplies: r.chests.map(({ x, y, z }) => ({ x, y, z })) });
        }
      }
      return out;
    }
    shared.building = {
      rooms: roomsNow, villagerSpots, handmade,
      onRoomDone(fn) { doneFns.add(fn); for (const r of roomsNow()) if (r.done) try { fn(r); } catch (e) { ctx.log("warn", `Base building: ${e.message}`); } return () => doneFns.delete(fn); },
      release(id, reason) { if (!s.bots()[id]) return false; stop([id]); ctx.log("info", `Base building: ${info(id)?.name || id} leaves the build${reason ? ` (${reason})` : ""}`); return true; }
    };

    // ---- Bots
    function startRunner(id) {
      halt(id); const bot = live.get(id), bid = s.bots()[id], b = bid && s.build(bid);
      if (!bot || !b || b.done || paused.has(id) || lending.waiting(id) || closed(b)) return;
      let site; try { site = siteOf(b); } catch (e) { ctx.log("error", `Base building: ${e.message}`); return; } if (!site) return;
      const name = info(id)?.name || `bot ${id}`;
      const r = createRunner({ bot, id, name: bot.username || name, project: site.project, team: site.team, supplies: site.supplies, goals: ctx.bot.goals,
        settings: () => { const c = s.build(bid) || b; return { ...c, wall: c.plan?.wall || "cobbled_deepslate", noHelpers: c.kind === "proof" }; },
        online: () => info(id)?.state?.status === "online" && !!live.get(id)?.entity,
        notify: (text, kind) => ctx.bots.notify(id, text, kind), log: (level, msg) => { if (level !== "debug") ctx.log(level, `[${name}] Base building: ${msg}`); }, onDone: () => finished(b, bot), storageClose: () => storageClose(b), storageWalk: () => storageClose(b, (s.build(bid) || b).hikeMax), handmade, rates: pace, travel, home: crews.homeFor(id, bid) });
      runners.set(id, r); r.start();
    }
    // Starts a bot, once its own job waits.
    async function begin(id) { if (await lending.hold(id) && s.bots()[id] && !runners.has(id)) startRunner(id); }
    const lending = createLending({ store: s, shared: () => shared, botOf: id => live.get(id), building: id => !!s.bots()[id], stays: id => crews.stays(id), begin: id => { begin(id).catch(e => ctx.log("error", `Base building: ${e.message}`)); }, notify: (id, t, k) => ctx.bots.notify(id, t, k), log: (l, m) => ctx.log(l, `Base building: ${m}`) });
    // Areas can be drawn while bots build: they stop, and go on when the area is gone.
    const shut = new Set();
    ctx.schedule.every(4000, () => {
      for (const b of s.builds()) { if (!botsOf(b.id).length) { shut.delete(b.id); continue; } const why = closed(b); if (why && !shut.has(b.id)) { shut.add(b.id); for (const id of botsOf(b.id)) halt(id); ctx.log("warn", `Base building: ${b.name} stopped. ${why}`); } else if (!why && shut.delete(b.id)) for (const id of botsOf(b.id)) begin(id); }
      for (const b of s.builds()) if (!b.done && botsOf(b.id).length) try { decide(b); } catch (e) { ctx.log("warn", `Base building: ${e.message}`); }
      lending.tick().catch(e => ctx.log("warn", `Base building: ${e.message}`));
    });
    ctx.bots.onConnect((bot, b) => {
      live.set(b.id, bot); crews.dress(b.id, bot);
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
      // Hungry: a bot on its own hunts on its next trip, nobody has food for it.
      foodTrip: id => crews.alone(id) && !!runners.get(id)?.hungry(),
      keep: (item, id) => !!runners.get(id)?.keeps(item),
      // For the Controller: a bot of a build that only waits for materials can go and get what was asked
      // for. One bot of a team stays, to use what comes in.
      gatherHelper: id => { if (crews.alone(id) || !runners.get(id)?.idle() || !runners.get(id).mayLeave() || shared.controller?.pausedJob?.(id)) return false; const team = botsOf(s.bots()[id]), here = team.filter(x => runners.has(x) && runners.get(x).view().status !== "gathering"); return team.length === 1 || here.length > 1; }
    };
    ctx.bots.addRole?.(b => s.bots()[b.id] ? "building" : null);
    ctx.bots.addStorageBotVeto?.((from, to) => s.bots()[to] ? "That bot is building a base. Stop it on the Base building page first." : null);

    const whyNot = id => { const b = info(id); if (!b) return "No such bot"; if (ctx.bots.isStorageBot ? ctx.bots.isStorageBot(id) : id === ctx.bots.storageBotId()) return "it's the storage bot"; return s.bots()[id] ? null : lending.look(id).no || null; };
    const missing = b => !planOf(b) ? "Add at least one room first." : !b.at ? "Set the place first." : null;
    // What the first start asks about: the materials, crops in the way, and areas to stay out of.
    const sign = b => `${planOf(b)?.count()}:${JSON.stringify(b.plan)}:${!!b.useBooks}`;
    // A crew on its own: everything is made, from what is mined. What isn't found in the overworld stays with the user.
    function onTheirOwn(list) {
      if (!handmade) return { stock: [], craft: [], from: [], get: [], you: list, plan: true };
      const raw = handmade.raw(registry(), list), far = raw.filter(r => r.cannot || native(r.item) !== "overworld" || !(/^(leather|white_wool|feather)$/.test(r.item) || (shared.gathering?.canGather?.(r.item, registry()) ?? true))), ids = new Set(raw.map(r => r.item));
      return { stock: [], from: [], craft: list.filter(x => !ids.has(x.item)), get: raw.filter(r => !far.includes(r)), you: far, plan: true };
    }
    function before(b) {
      const bp = planOf(b); if (!bp) throw fail(400, "Add at least one room first."); const site = siteOf(b), sum = new Map();
      if (site?.project.seen()) for (const n of site.project.needs()) sum.set(n.item, (sum.get(n.item) || 0) + n.count); else for (const [k, n] of Object.entries(bp.materials(registry()))) sum.set(k, n);
      const list = [...sum].map(([item, count]) => ({ item, count })), uses = b.alone ? onTheirOwn(list) : (site?.supplies || suppliesOf(b.id)).preview(list);
      uses.shop = shopHas(b, uses.you); uses.you = uses.you.filter(x => !uses.shop.includes(x));
      // Crops, as far as the bots in the game can see them now.
      const crops = new Map(), P = site?.project, eyes = P ? [...live.values()].filter(x => x.entity).map(x => P.viewOf(x)) : []; let hidden = 0;
      if (P && b.kind !== "proof") for (const i of P.cells) { const p = P.pos(i), at = eyes.find(e => e(...p)); if (!at) { hidden++; continue; } const d = P.cropAt(at, ...p); if (d) crops.set(d.name, (crops.get(d.name) || 0) + 1); }
      return { uses, alone: !!b.alone, shop: b.shop ? { limit: b.shopLimit, keep: b.shopKeep, ready: !!shared.shop } : null, useBooks: !!b.useBooks, crops: [...crops].map(([item, count]) => ({ item, count })), digCrops: !!b.crops, seen: !!P && !hidden, closed: closed(b), agreed: b.agreed === sign(b) };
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
        if (b.alone) try { shared.autoeat?.switchOn?.(id, "it lives on its own at a build now"); } catch (e) { ctx.log("warn", `Base building: ${e.message}`); }   // nobody else feeds it, and it never goes to storage for food
        halt(id); const { waits = [] } = s.bots()[id] || s.lent()[id] ? {} : lending.look(id); lending.lend(id, waits); s.setBot(id, b.id); started.push(id);
        if (waits.length || s.lent()[id]) { ctx.bots.notify(id, `Base building: its own job waits until the build is done`, "info"); begin(id).catch(e => ctx.log("error", `Base building: ${e.message}`)); }
        else if (shared.controller?.hold?.(id, "building")) { paused.add(id); ctx.bots.notify(id, "Base building: starts when the current request is done", "info"); } else startRunner(id);
      }
      if (started.length) { ctx.bots.rolesChanged?.(); ctx.log("info", `Base building: ${started.length} bots started on ${b.name}`); }
      if (!started.length) throw fail(409, refused.join(". ")); return { started: started.length, refused };
    }
    function stop(ids) { for (const id of ids) { s.setBot(id, null); paused.delete(id); halt(id); ctx.bots.notify(id, "Base building stopped", "info"); } ctx.bots.rolesChanged?.(); }

    // ---- New bots for a build (src/crew.js)
    const near = (b, bot) => { const box = boxOf(b), p = bot.entity?.position; return !!box && !!p && (!b.dimension || travel.worldOf(bot) === b.dimension) && Math.hypot(Math.max(box.x1 - p.x, 0, p.x - box.x2 - 1), Math.max(box.y1 - p.y, 0, p.y - box.y2 - 1), Math.max(box.z1 - p.z, 0, p.z - box.z2 - 1)) <= 24; };
    const crews = createCrews({ whyNot, storageOf: crewStorage, store: s, ctx, live, travel, lib, goals: ctx.bot?.goals, siteOf, box: boxOf, near, start, way: b => planOf(b)?.entrance ? b.at : null, settings: id => s.build(s.bots()[id]) || store.DEFAULTS,
      ready: (b, agreed) => { const why = missing(b) || closed(b); if (why) throw fail(409, why); if (b.done) throw fail(409, "That build is finished already."); if (b.agreed !== sign(b) && !agreed) throw fail(409, "Look at what the build will use first, then start it."); } });
    // For other plugins: which bots are a crew on its own, and what it lacks.
    shared.building = { ...(shared.building || {}), crew: Object.assign(bid => { const b = s.build(bid); return b && { id: b.id, name: b.name, alone: !!b.alone, dimension: b.dimension || null, bots: botsOf(b.id), short: sites.get(b.id)?.team.short || null }; }, { keepAlone: id => crews.keepAlone(id), saveHome: (id, io) => crews.saveHome(Number(id), io), aloneBot: id => crews.alone(id) }) };
    for (const [id, bot] of live) crews.dress(id, bot);
    ctx.schedule.every(3000, () => { try { crews.tick(); } catch (e) { ctx.log("error", `Base building: new bots: ${e.message}`); } });

    // ---- Page
    const seen = new Map();
    function buildView(b) {
      const bp = planOf(b), site = sites.get(b.id), at = seen.get(b.id);
      let prog = null; if (site) { if (at && Date.now() - at.t < 2500) prog = at.p; else { prog = site.project.progress(); seen.set(b.id, { t: Date.now(), p: prog }); } }
      const { plan, ...rest } = b, r = bp?.report;
      return { ...rest, plan, crew: crews.view(b.id), missing: missing(b), closed: closed(b), bots: botsOf(b.id), progress: prog, waiting: site ? site.supplies.last() : null, market: shopView(b), order: orderView(b, site), loaded: loadedView(b, bp), leftover: site ? site.team.leftover : 0,
        size: bp ? { x: bp.sx, y: bp.sy, z: bp.sz, blocks: bp.blockCount ??= bp.count() } : null, parts: (bp?.groups || []).map(g => ({ name: g.name, notes: g.notes })),
        proof: r ? { off: !!r.off, lights: Array.isArray(r.lights) ? r.lights.length : r.lights || 0, slabs: Array.isArray(r.capped) ? r.capped.length : r.capped || 0, unsafe: r.unsafe?.length || 0, landings: r.landings ? r.landings.length : null } : null };
    }
    const orderView = (b, site) => !b.done && site?.order ? site.order.slice(0, 40).map(x => ({ name: x.name, why: x.why })) : null;
    // What stays loaded while somebody stands in the middle of the base. The server says how far that is.
    function loadedView(b, bp) {
      if (!bp || b.kind !== "rooms" || !bp.areas?.length) return null; const mid = [bp.sx / 2, bp.sz / 2], real = botsOf(b.id).map(id => Number(live.get(id)?.game?.simulationDistance ?? live.get(id)?.game?.serverViewDistance)).filter(n => n > 0), chunks = real.length ? Math.min(...real) : b.plan.loaded || 8, reach = chunks * 16;
      const out = bp.areas.filter(a => Math.max(Math.abs(a.box.x1 - mid[0]), Math.abs(a.box.x2 + 1 - mid[0]), Math.abs(a.box.z1 - mid[1]), Math.abs(a.box.z2 + 1 - mid[1])) > reach).map(a => a.name); return { chunks, server: real.length > 0, outside: out };
    }
    const spot = p => ({ x: Math.floor(p.x), y: Math.floor(p.y + 0.4), z: Math.floor(p.z) });
    const view = () => ({ builds: s.builds().map(buildView), plugins: { storage: !!shared.storage?.sources, crafting: !!shared.crafting?.request, gathering: !!shared.gathering?.collect || !!shared.controller?.supply }, accounts: !ctx.bots.newAccount ? "old" : ctx.bots.canMakeAccounts() ? "ready" : "password",
      bots: ctx.bots.list().map(b => { const bot = live.get(b.id), bid = s.bots()[b.id] || null; return { id: b.id, name: b.name, status: b.state?.status || "offline", build: bid, paused: paused.has(b.id) || lending.waiting(b.id), lends: (n => n.length ? n.map(x => shared.jobs[x]?.label || x).join(" and ") : bid ? null : lending.look(b.id).text || null)(lending.jobs(b.id)), why: bid ? null : whyNot(b.id), work: runners.get(b.id)?.view() || null, home: (h => h && (h.at ? "build" : h.refused ? "none" : "soon"))(s.homes()[b.id]), world: bot?.entity ? travel.worldOf(bot) : null, position: bot?.entity ? spot(bot.entity.position) : null }; }) });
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
    http.get("/building/options", (req, res) => { const reg = registry(); res.json({ rooms: Object.fromEntries(Object.entries(ROOMS).map(([k, r]) => [k, { label: r.label, about: r.about, options: r.options, only: r.only, not: r.not }])), defaults: planner.DEFAULTS, lamps: planner.LAMPS, woods: reg.blocksArray.filter(b => /_fence$/.test(b.name) && !/nether_brick/.test(b.name)).map(b => b.name.replace("_fence", "")), walls: reg.blocksArray.map(b => b.name).filter(n => planner.wallOk(n, reg)) }); });
    http.post("/building/builds", handle(req => { const b = req.body || {}; return create({ name: b.name || `Base ${s.builds().length + 1}`, kind: "rooms", plan: planner.validate(b.plan || {}, planner.DEFAULTS, registry()) }); }));
    http.put("/building/builds/:bid", handle(req => {
      const b = buildOf(req), v = store.validate(req.body || {}, b, registry()), same = k => JSON.stringify(v[k]) === JSON.stringify(b[k]), redraw = !same("plan") || !same("turn") || !same("proofFile"), move = !same("at") || !same("clear") || !same("crops") || !same("name");
      if (redraw || !same("at") || !same("clear") || !same("crops")) idle(b);
      if (redraw || !same("at")) { if (s.temps(b.id).length && b.at) throw fail(409, "Helper blocks of this build still stand. Let the bots finish it, or delete it and start a new one."); v.done = false; v.result = null; }
      if (!same("at")) v.dimension = null;   // typed in: the bots find out which world it is
      const n = s.set(b.id, v); if (redraw) { try { draw(n); } catch (e) { s.set(b.id, b); draw(b); throw e; } } else if (move && !botsOf(b.id).length) sites.delete(b.id);
    }));
    http.post("/building/builds/:bid/everything", handle(req => {   // the rooms already on the list stay, what is missing is added
      const b = idle(buildOf(req)); if (b.kind !== "rooms") throw fail(400, "That build comes from a file"); if (s.temps(b.id).length && b.at) throw fail(409, "Helper blocks of this build still stand. Let the bots finish it first.");
      const have = b.plan.rooms || [], count = t => have.filter(r => r.type === t).length, seen = {}, more = planner.everything(b.plan.site || planner.DEFAULTS.site).filter(r => (seen[r.type] = (seen[r.type] || 0) + 1) > count(r.type));
      const n = s.set(b.id, store.validate({ plan: { rooms: have.concat(more) } }, { ...b, done: false, result: null }, registry())); try { draw(n); } catch (e) { s.set(b.id, b); draw(b); throw e; } return { added: more.length };
    }));
    http.delete("/building/builds/:bid", handle(req => { const b = idle(buildOf(req)); crews.forget(b.id); s.remove(b.id); plans.delete(b.id); sites.delete(b.id); }));
    http.post("/building/builds/:bid/here", handle(req => { const b = idle(buildOf(req)); if (s.temps(b.id).length && b.at) throw fail(409, "Helper blocks of this build still stand at the old place."); const bot = botOf(req); s.set(b.id, { ...b, at: spot(bot.entity.position), dimension: travel.worldOf(bot), done: false, result: null }); sites.delete(b.id); }));
    http.post("/building/builds/:bid/start", handle(req => start(buildOf(req), req.body?.bots, !!req.body?.agreed)));
    http.get("/building/builds/:bid/before", (req, res) => { try { res.json(before(buildOf(req))); } catch (e) { if (!e.status) ctx.log("error", `Base building page: ${e.message}`); res.status(e.status || 500).json({ error: e.message }); } });
    http.post("/building/builds/:bid/stop", handle(req => { const b = buildOf(req), only = req.body?.bots; if (!only) crews.stop(b.id); stop(botsOf(b.id).filter(id => !only || only.map(Number).includes(id))); }));
    http.post("/building/builds/:bid/retry", handle(req => { const site = sites.get(buildOf(req).id); if (!site) throw fail(409, "Start a bot on it first"); const t = site.team; for (const p of t.left || []) site.project.addTemp(...p); t.left = []; t.leftover = 0; return { again: site.project.retry() }; }));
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
  _handmade(x) { handmade = x; },   // for tests
  shutdown() { stopAll(); }
};
