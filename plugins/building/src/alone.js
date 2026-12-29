// A crew on its own (build setting "alone"): no storage, no Crafting, no help from bots outside it. A
// builder goes out, makes its tools from nothing, hunts something to eat, mines the raw things, crafts
// them on the spot (handmade.js), and carries them back to the build.
const { native } = require("./travel"), kit = require("./kit"), bag = require("./bag");
const MEAT = ["cow", "mooshroom", "pig", "sheep", "rabbit"];
const FROM = { leather: ["cow", "mooshroom"], white_wool: ["sheep"], feather: ["chicken"], rabbit_hide: ["rabbit"] };   // what only animals give
const words = n => String(n).replace(/_/g, " "), sleep = ms => new Promise(r => setTimeout(r, ms));
const FOOD_LOW = 40, FOOD_FULL = 100;   // food points it carries

// o: { bot, id, settings(), team, travel, lib, goals, shared(), log, handmade, box, io(): { check, interrupted, say }, carried(), teleport(cmd), canReturn(), scale }
function createAlone(o) {
  const { bot, id, settings, team, travel, lib, goals } = o, scale = o.scale || 1, log = o.log || (() => {});
  const T = lib("teleport"), nap = ms => sleep(ms * scale);
  const have = n => o.carried(n), all = () => new Map(bot.inventory.items().map(i => [i.name, have(i.name)]).filter(([, n]) => n > 0));
  const making = () => team.making ||= new Map();
  const where = { landed: false, out: null, gear: false, tool: false, sell: null };   // landed: out there by /rtp, Gathering may use it again to move on · out: the world this trip is in · gear: it is out for its own gear · tool: it is making itself a pickaxe
  // A trip is over when the bot dies on the way or something brings it home (Combat & safety does both).
  // Whatever it was walking to is in another world then, and at a build in the sky that is a walk off the edge.
  function watched(io) {
    if (io.gone) return io; const born = o.deaths?.() || 0;
    const gone = () => (o.deaths?.() || 0) !== born ? "it died on the way" : where.out && bot.entity && travel.worldOf(bot) !== where.out ? "it was brought back from its trip" : null;
    return { ...io, gone, interrupted: () => io.interrupted() || !!gone(), check() { io.check(); const why = gone(); if (why) throw Object.assign(new Error(why), { hold: true, gone: true }); } };
  }

  const distBox = () => { const p = bot.entity.position, b = o.box; return Math.hypot(Math.max(b.x1 - p.x, 0, p.x - b.x2), Math.max(b.z1 - p.z, 0, p.z - b.z2)); };
  // On foot to a fresh place, not too near the build: nothing is dug up around it.
  async function wander(io, far = 130) {
    const p0 = bot.entity.position.clone(), s = settings(), same = !s.dimension || travel.worldOf(bot) === s.dimension, max = Math.max(200, (s.hikeMax || 0) * 0.6), c = same ? { x: (o.box.x1 + o.box.x2) / 2, z: (o.box.z1 + o.box.z2) / 2 } : bot.entity.position;
    for (let i = 0; i < 5; i++) {
      const a = Math.random() * Math.PI * 2, r = same ? Math.min(max, distBox() + far + Math.random() * 60) : far, to = same && distBox() > max ? c : bot.entity.position;
      io.say("walking to a place to mine"); await lib("hike").hike(bot, { x: Math.floor((to === c ? c.x : to.x) + Math.cos(a) * (to === c ? r : far)), y: null, z: Math.floor((to === c ? c.z : to.z) + Math.sin(a) * (to === c ? r : far)) }, { within: 12, tries: 3, quiet: !same || distBox() > 96 ? 0 : 96, interrupted: io.interrupted, goals });
      io.check(); if (bot.entity.position.distanceTo(p0) > Math.min(30, far * 0.6) && (!same || distBox() >= 100)) return true;
    }
    return !same || distBox() >= 100;
  }
  // To where raw materials are: by /rtp when it can get back from anywhere, else on foot around the build.
  async function goOut(world, io) {
    io = watched(io); where.out = null; await leave(world, io); where.out = travel.worldOf(bot);
  }
  async function leave(world, io) {
    const s = settings(); where.landed = false;
    if (travel.worldOf(bot) !== world) {
      if (world !== "overworld") throw new Error(`it can't get to the ${world === "the_end" ? "End" : "Nether"} for materials`);
      const r = await travel.toOverworld(bot, id, s, { interrupted: io.interrupted, say: io.say, memo: team.exits ||= {}, home: null }); io.check();
      if (!r.ok) throw Object.assign(new Error(`couldn't get out of here for materials. ${r.why}`), { stayed: true }); where.landed = r.landed; if (r.landed) return;
    }
    if (o.canReturn() && s.rtpCommand && !T.missing(bot, s.rtpCommand)) { io.say(s.rtpCommand); if (await T.teleportStill(bot, s.rtpCommand, { waitMs: (s.returnWaitSeconds + 20) * 1000, minDistance: 32, interrupted: io.interrupted })) { await travel.settle(bot); io.check(); where.landed = true; return; } io.check(); }
    if (!await wander(io)) throw new Error("couldn't walk to a place to mine");
  }
  // by: when it has to be over, for something it may never find.
  async function get(item, count, io, by = Infinity) {
    const G = o.shared().gathering; if (!G?.collect) throw new Error("the crew needs the Gathering plugin to mine for itself"); io = watched(io);
    const until = have(item) + count; let why = "";
    for (let i = 0, full = 0; i < 4 && have(item) < until && Date.now() < by; i++) {
      io.check(); if (!where.tool && o.handmade?.canDig && !o.handmade.canDig(bot, item)) await basics(io);   // it broke or got lost on the way: nothing goes on without one
      await makeRoom(io); io.say(`getting ${until - have(item)} ${words(item)}`);
      const had = have(item), t0 = Date.now(), stop = setInterval(() => { if (io.gone()) { clearInterval(stop); G.cancelCollect?.(id, io.gone()); } }, 250);   // it would start all over with bare hands, from wherever the bot is
      const r = await G.collect(id, { item, count: until - have(item), reason: "base building", where: where.landed ? "rtp" : "here", there: true, keep: true, hold: true, timeoutMs: Math.max(30000, Math.min(where.landed ? 45 * 60000 : 10 * 60000, by - Date.now())) }).finally(() => clearInterval(stop));
      io.check(); o.pace?.note(item, (Date.now() - t0) / 1000, have(item) - had); why = r?.message || ""; if (have(item) >= until) return;
      // A bag that filled up on the way is no reason to give up: emptied, it goes on from there.
      if (bot.inventory.emptySlotCount() < 3 && full++ < 20) { await makeRoom(io); if (bot.inventory.emptySlotCount() >= 6) { i--; continue; } }
      if (!where.landed) await wander(io); else await nap(3000);
    }
    if (have(item) < until) throw new Error(`couldn't get enough ${words(item)}${why ? ` (${why})` : ""}`);
  }
  const byBuild = () => (!settings().dimension || travel.worldOf(bot) === settings().dimension) && distBox() < 96;
  // Plain rock with nothing wet beside it, no sand that would come down, and not what it stands on.
  const diggable = q => { const name = q => bot.blockAt(q)?.name || ""; return lib("hike").NATURAL.test(name(q)) && !/sand$|gravel|concrete_powder/.test(name(q.offset(0, 1, 0))) && ![[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, -1]].some(([x, y, z]) => /water|lava/.test(name(q.offset(x, y, z)))); };
  async function digAway(q, io) {
    io.check(); const b = bot.blockAt(q); if (!b || !diggable(q)) return false;
    try { const t = bot.pathfinder.bestHarvestTool(b); if (t && bot.heldItem?.slot !== t.slot) await bot.equip(t, "hand"); await bot.dig(b, true); return true; } catch { io.check(); return false; }
  }
  // Everything that takes part in what this bot is after: the build, what it was sent for, its own gear.
  const needCount = item => item === where.sell ? Infinity : o.needCount?.(item) || 0;   // where.sell: what it gathers right now to sell
  const useful = () => bag.useful(bot.registry, [...new Set([...(o.needs?.() || []), ...(making().get(id)?.keys() || []), ...kit.missing(bot), ...(where.sell ? [where.sell] : [])])].map(item => ({ item, count: 1 })), o.handmade?.plan || (() => ({ raw: new Map(), steps: [] })));
  // A full bag stops all mining and crafting, so what it can't use goes first. Not by the build: it would lie about there.
  // For its own gear and tools, and for `craft`, what it is about to make, materials for the build go too.
  async function makeRoom(io, want = 6, craft = null) {
    if (where.tool && !where.gear) want = Math.min(want, 4);
    if (bot.inventory.emptySlotCount() >= want || byBuild() && !craft) return;
    const hard = where.gear || where.tool || !!craft, spare = craft ? bag.useful(bot.registry, [{ item: craft, count: 1 }], o.handmade.plan) : undefined;
    const list = bag.junk(bot, { keep: useful(), want: craft || where.tool && !where.gear ? want : want + 4, plain: o.plain, stoneToo: hard, need: needCount, hard, spare }); if (!list.length) return;
    io.say("throwing away what it can't use"); const side = async (dx, dz) => { const p = bot.entity.position.floored(); for (let k = 1; k <= 3; k++) for (const dy of [1, 0]) await digAway(p.offset(dx * k, dy, dz * k), io); };
    const n = await bag.empty(bot, list, { check: io.check, clear: side, plain: o.plain }); if (n) log("info", `threw ${n} stacks away to make room: ${[...new Set(list.map(i => words(i.name)))].slice(0, 6).join(", ")}`);
  }
  // Down in a narrow mine there is no spot for a table and furnaces: it takes the plain rock around itself out.
  async function clearRoom(io) {
    if (byBuild()) return false;
    const p = bot.entity.position.floored(); let dug = 0;
    for (const dy of [1, 0]) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) { if (!diggable(p.offset(dx, dy, dz))) continue; io.say("making room for the crafting table"); if (await digAway(p.offset(dx, dy, dz), io)) dug++; }
    return dug > 0;
  }
  const WET = /water|lava|kelp|seagrass|bubble_column/, wet = (p = bot.entity.position) => [0, 1].some(dy => { const b = bot.blockAt(p.offset(0, dy + 0.1, 0)); return !!b && (WET.test(b.name) || /true/.test(b.getProperties?.()?.waterlogged)); });
  // Crafting takes a while, and in water that is long enough to drown: up for air first, then to the nearest dry ground.
  async function dryLand(io) {
    if (bot.pathfinder?.goal) { bot.pathfinder.setGoal(null); bot.clearControlStates?.(); await sleep(300); }   // nothing left over that walks it on, back in
    for (let i = 0; i < 4 && wet(); i++) {
      io.check(); io.say("getting out of the water first"); const under = () => WET.test(bot.blockAt(bot.entity.position.offset(0, 1.62, 0))?.name || "");
      try { for (let n = 0; n < 100 && under(); n++) { bot.setControlState("jump", true); await sleep(100); io.check(); } } finally { bot.setControlState("jump", false); }
      const p = bot.entity.position.floored(), l = [], solid = q => bot.blockAt(q)?.boundingBox === "block", free = q => { const b = bot.blockAt(q); return !!b && b.boundingBox === "empty" && !WET.test(b.name); };
      for (let dx = -24; dx <= 24; dx++) for (let dz = -24; dz <= 24; dz++) for (let dy = 5; dy >= -3; dy--) { const q = p.offset(dx, dy, dz); if (!free(q)) continue; if (free(q.offset(0, 1, 0)) && solid(q.offset(0, -1, 0))) { l.push(q); break; } }
      l.sort((a, b) => a.distanceTo(p) - b.distanceTo(p)); let there = false;
      // Straight at it, as a swimmer does: the pathfinder often knows no way out of the water. On foot only when that fails.
      for (const q of [l[0], l[8], l[40]].filter(Boolean)) {
        const end = Date.now() + 4000 + q.distanceTo(p) * 1000;
        try { while ((wet() || Math.hypot(q.x + 0.5 - bot.entity.position.x, q.z + 0.5 - bot.entity.position.z) > 0.4) && Date.now() < end) { io.check(); await bot.lookAt(q.offset(0.5, 1.6, 0.5), true); bot.setControlState("forward", true); bot.setControlState("jump", wet()); await sleep(50); } } finally { for (const c of ["forward", "jump"]) bot.setControlState(c, false); }
        if (wet()) try { await travel.walk(bot, new goals.GoalNear(q.x, q.y, q.z, 0), "dry ground", 25000, io.interrupted); } catch { io.check(); }
        await sleep(300); if (!wet()) { there = true; break; }
      }
      if (!there) { if (where.landed) await goOut("overworld", io); else await wander(io, 60); }
    }
    if (wet()) throw new Error("stands in water and found no dry ground");
  }
  // Crafts right here; with no room for the table it walks a little and tries again.
  async function make(item, count, io) {
    for (let i = 0; ; i++) {
      try { await dryLand(io); await makeRoom(io, 4); await makeRoom(io, 2, item); await o.handmade.tidy?.(bot, { check: io.check }); if (wet()) await dryLand(io); io.say(`making ${count} ${words(item)}`); return await o.handmade.make(bot, item, count, { say: t => io.say(t), check: io.check }); }
      catch (e) {
        io.check(); if (e.cancelled || e.hold || i >= (e.noWater ? 8 : 3)) throw e;
        if (e.lacking) { if (e.lacking.some(r => r.cannot)) throw e; for (const r of e.lacking) await (FROM[r.item] ? huntFor : get)(r.item, r.count, io); continue; }
        if (e.noRoom && i < 2 && await clearRoom(io)) continue;
        log("info", `couldn't make ${words(item)} here (${e.message}), trying ${e.noWater ? "somewhere else" : "a few steps further"}`);
        if (e.noWater && where.landed && i % 2) await goOut("overworld", io); else await wander(io, e.noWater ? 80 : 20);
      }
    }
  }

  // ---- Something to eat
  const points = () => bot.inventory.items().reduce((n, i) => n + (i.name === "chicken" || /rotten|spider_eye|poison|puffer|suspicious|chorus/.test(i.name) ? 0 : (bot.registry.foodsByName?.[i.name]?.foodPoints || 0) * i.count), 0);
  const lamb = e => (e.height || 1) < (e.name === "chicken" || e.name === "rabbit" ? 0.3 : 0.75);   // the young leave nothing
  const named = e => { try { return !!e.getCustomName?.(); } catch { return true; } };
  // want: { item, count } instead of something to eat. What it eats comes along with that anyway.
  async function hunt(io, ms = 6 * 60000, want = null) {
    const end = Date.now() + ms * scale, skip = new Set(), kinds = want ? FROM[want.item] : MEAT, until = want ? have(want.item) + want.count : 0; let dry = 0;
    while ((want ? have(want.item) < until : points() < FOOD_FULL) && Date.now() < end && dry < 4) {
      io.check(); const me = bot.entity.position;
      const e = Object.values(bot.entities).filter(e => kinds.includes(e.name) && !lamb(e) && !skip.has(e.id) && !named(e) && e.position.distanceTo(me) < 64).sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0];
      if (!e) { dry++; io.say("looking for animals"); await wander(io, 60); continue; }
      io.say(`hunting a ${e.name}`); dry = 0; let last = null;
      try {
        const arm = bot.inventory.items().filter(i => /_(sword|axe)$/.test(i.name)).sort((a, b) => (/_sword$/.test(b.name) ? 1 : 0) - (/_sword$/.test(a.name) ? 1 : 0))[0]; if (arm) await bot.equip(arm, "hand");
        for (let i = 0; i < 25 && bot.entities[e.id]; i++) {
          io.check(); last = e.position.clone(); if (e.position.distanceTo(bot.entity.position) > 2.8) await travel.walk(bot, new goals.GoalNear(e.position.x, e.position.y, e.position.z, 2), "the animal", 12000, io.interrupted);
          if (!bot.entities[e.id]) break; if (e.position.distanceTo(bot.entity.position) > 3.2) continue;
          await bot.lookAt(e.position.offset(0, (e.height || 1) * 0.6, 0), true); bot.attack(e); await sleep(arm ? 1000 : 600);
        }
      } catch (x) { io.check(); }
      skip.add(e.id);
      if (last && !bot.entities[e.id]) { await nap(800); try { await travel.walk(bot, new goals.GoalNear(last.x, last.y, last.z, 0), "the meat", 10000, io.interrupted); } catch { io.check(); } await nap(600); }
    }
    return want ? have(want.item) >= until : points();
  }
  async function huntFor(item, count, io) {
    const until = have(item) + count;
    for (let i = 0; i < 6 && have(item) < until; i++) { if (i) { if (!where.landed) break; await goOut("overworld", io); } await hunt(io, 8 * 60000, { item, count: until - have(item) }); }
    if (have(item) < until) throw new Error(`found too few animals for ${count} ${words(item)}`);
  }
  // Any wood will do for most things: the kind that grows here, the most of it first.
  function woodHere() {
    const reg = bot.registry, ids = new Map(Object.values(reg.blocksByName).filter(b => /^(?!stripped).*_log$/.test(b.name)).map(b => [b.id, b.name])), n = {};
    try { for (const p of lib("finder").findBlocks(bot, { matching: [...ids.keys()], point: bot.entity.position, maxDistance: 64, count: 200 })) { const k = bot.blockAt(p)?.name; if (k) n[k] = (n[k] || 0) + 1; } } catch {}
    return Object.keys(n).sort((a, b) => n[b] - n[a])[0] || null;
  }
  // What it can get by itself at all. The rest only the user can bring.
  // Things that a block does drop, but that nobody finds by looking for that block.
  const NOWHERE = /^(string|book|cobweb|slime_block|honey_block|honeycomb_block|bone_block|hay_block|resin_\w+|sponge|wet_sponge|bell|beacon|conduit|lodestone|enchanting_table|brewing_stand|ender_chest|end_rod|sea_lantern|prismarine_crystals|\w+_(head|skull|shulker_box)|shulker_box)$/;
  const canGet = n => { try { return !!FROM[n] || (!NOWHERE.test(n) && native(n) === "overworld" && !!o.shared().gathering?.canGather?.(n, bot.registry)); } catch { return false; } };
  const known = new Map();
  function possible(item) {
    if (!known.has(item)) { let ok = false; try { ok = canGet(item) || o.handmade.raw(bot.registry, [{ item, count: 1 }]).every(r => !r.cannot && canGet(r.item)); } catch {} known.set(item, ok); }
    return known.get(item);
  }

  // Everything on a list that changes with what it carries: wood first, then what lies about, then what takes a pickaxe.
  async function gatherAll(list, io, goOn = false, by = Infinity) {
    const problems = [], failed = new Set(), rank = n => /_log$/.test(n) ? 0 : FROM[n] ? 1 : /stone|deepslate|coal|raw_|diamond|redstone|lapis|obsidian|andesite|diorite|granite|tuff/.test(n) ? 3 : 2;
    for (let n = 0; n < 24; n++) {
      if (Date.now() > by) break; if (goOn && bot.inventory.emptySlotCount() < 2) await makeRoom(io); if (goOn && bot.inventory.emptySlotCount() < 2) break;   // no room for more: what is there gets made and carried home first
      const todo = list().filter(r => r.count > 0 && !r.cannot && !failed.has(r.item)).sort((a, b) => rank(a.item) - rank(b.item)); if (!todo.length) break;
      let { item, count } = todo[0];
      try {
        // The first try with whatever wood is here. What still has to be another kind is on the list again after that.
        if (/_log$/.test(item) && !failed.has("wood")) { failed.add("wood"); const w = woodHere(); if (w) { item = w; count = todo.filter(r => /_log$/.test(r.item)).reduce((t, r) => t + r.count, 0); } }
        if (FROM[item]) await huntFor(item, count, io); else await get(item, count, io, by);
      } catch (e) { io.check(); if (!goOn) throw e; problems.push(e.message); failed.add(item); if (item !== todo[0].item && have(item)) continue; }
    }
    return problems;
  }
  // From nothing to an iron pickaxe: a tree, a wooden one, a stone one.
  async function basics(io) {
    const was = where.tool; where.tool = true;
    try { for (let i = 0; i < 6; i++) { const t = o.handmade.tools(bot); if (!t) break; try { await gatherAll(() => (o.handmade.tools(bot) || t).raw, io); await make(t.item, 1, io); } catch (e) { io.check(); if (t.item !== "iron_pickaxe" || e.cancelled || e.hold) throw e; log("info", `no iron pickaxe for now: ${e.message}`); break; } } } finally { where.tool = was; }
  }
  async function fill(io) {
    if (points() < FOOD_LOW || bot.food < 12) { try { for (let i = 0; i < 3 && points() < FOOD_LOW; i++) { if (i && where.landed) await goOut("overworld", io); else if (i) break; await hunt(io); } } catch (e) { io.check(); log("info", `hunting: ${e.message}`); } if (!points() && bot.food < 8) log("warn", "found nothing to eat"); }
  }
  // Its own gear comes before the build: up to a full set of diamond tools and armor (kit.js). Whatever
  // it has made when the time is up is worn and used. Gives back what is still missing.
  // earn(io): as in trip.
  async function kitUp(io, minutes = 60, { earn = null } = {}) {
    io = watched(io); where.out = null; where.gear = true;
    let by = Date.now() + minutes * 60000; const step = async (what, fn) => { try { return await fn(); } catch (e) { io.check(); if (e.cancelled || e.hold) throw e; log("info", `${what}: ${e.message}`); return null; } };
    if (!o.handmade) throw new Error("this version can't craft by itself yet");
    await step("putting armor on", () => kit.wear(bot)); if (!kit.missing(bot).length) return [];
    const rich = () => have("diamond") >= kit.cost(kit.missing(bot));   // it has them all already, from the shop or the crew's chests: then no iron comes first
    // The pickaxe first, it makes the rest quicker. Then what keeps it alive. Diamonds become a piece as
    // soon as there are enough for one: what it wears is safer than what it carries.
    const failed = new Set(), KIT = [/pickaxe/, /helmet|chestplate|leggings|boots/, /sword|_axe|shovel|hoe/];
    const spend = async group => {
      const want = () => kit.missing(bot).filter(n => group.test(n) && !failed.has(n));
      for (let n; (n = want().find(x => have("diamond") >= kit.cost([x])));) { await step(words(n), () => make(n, 1, io)); if (kit.missing(bot).includes(n)) failed.add(n); await step("putting armor on", () => kit.wear(bot, { drop: true })); }
      return want();
    };
    await goOut("overworld", io); if (!rich()) await basics(io); for (const group of KIT) if ((await spend(group)).length) break;
    await fill(io); if (earn) { await step("for the shop", () => earn(io)); by = Date.now() + minutes * 60000; }
    // Iron for what it wears down there and a second pickaxe, and all the wood: nothing of it grows deep in the rock.
    const sticks = kit.missing(bot).reduce((n, x) => n + ({ pickaxe: 2, axe: 2, hoe: 2, sword: 1, shovel: 1 }[x.slice(8)] || 0), 0), armed = bot.inventory.items().some(i => /^(iron|diamond|netherite)_sword$/.test(i.name));
    const goal = [...(rich() ? [] : [...(kit.missing(bot).includes("diamond_pickaxe") ? [{ item: "iron_pickaxe", count: 2 }] : []), ...(armed ? [] : [{ item: "iron_sword", count: 1 }]), ...kit.bare(bot).map(k => ({ item: `iron_${k}`, count: 1 }))]), { item: "crafting_table", count: 1 }, { item: "stick", count: sticks }];
    const open = () => goal.filter(g => have(g.item) < g.count && !(/_(helmet|chestplate|leggings|boots)$/.test(g.item) && !kit.bare(bot).includes(g.item.slice(5))));
    for (const p of new Set(await gatherAll(() => o.handmade.raw(bot.registry, goal.filter(g => have(g.item) >= g.count || open().includes(g)), all()), io, true, Math.min(by, Date.now() + minutes * 30000)))) log("info", p);
    for (const g of open()) await step(words(g.item), () => o.handmade.raw(bot.registry, [g], all()).length ? null : make(g.item, g.count - have(g.item), io));
    await step("putting armor on", () => kit.wear(bot));
    for (const group of KIT) {
      for (let i = 0; i < 12; i++) {
        const want = await spend(group); if (!want.length || Date.now() > by) break;
        if (!rich()) await basics(io); if (!await step("diamonds", async () => { await get("diamond", kit.cost([want[0]]) - have("diamond"), io, by); return true; })) break;
      }
    }
    return kit.missing(bot);
  }
  // One trip for a part of what the build needs: [{ item, count }]. Everything it managed to get counts.
  // earn(io): once it has its tools and something to eat, to get money for the shop first (shop.js).
  async function trip(list, tools = [], { earn = null } = {}) {
    const io = watched(o.io()); where.out = null; where.gear = false; making().set(id, new Map(list.map(x => [x.item, x.count]))); let made = 0;
    try {
      if (!o.handmade) throw new Error("this version can't craft by itself yet");
      const t0 = Date.now(); await goOut("overworld", io); o.pace?.note("$trip", (Date.now() - t0) / 1000 + 60, 16);   // about a minute for the tools and the way back
      await basics(io); await fill(io);
      if (earn) await earn(io);
      // What it carries for the build already isn't used up for something else.
      const goal = new Map(); for (const n of o.needs?.() || []) if (have(n)) goal.set(n, have(n)); for (const x of [...tools.map(t => ({ item: `stone_${t}`, count: 1 })), ...list]) goal.set(x.item, (goal.get(x.item) || have(x.item)) + x.count);
      const lack = () => [...goal].map(([item, n]) => ({ item, count: n - have(item) })).filter(x => x.count > 0);
      const problems = [];
      problems.push(...await gatherAll(() => o.handmade.raw(bot.registry, [...goal].map(([item, count]) => ({ item, count })), all()), io, true));
      for (const x of lack()) { try { made += await make(x.item, x.count, io) || 0; } catch (e) { io.check(); problems.push(`${words(x.item)}: ${e.message}`); } }
      for (const p of new Set(problems)) log("warn", p); return { made, short: lack(), problems };
    } finally { making().delete(id); }
  }
  // Raw things or something simple made of them, without touching what it carries for the build.
  async function gatherFor(item, count, io) { const gear = where.gear; where.gear = false; where.sell = item; try { await gather(item, count, io); } finally { where.gear = gear; where.sell = null; } }
  async function gather(item, count, io) {
    const until = have(item) + count, mine = o.needs?.() || new Set(), use = () => { const m = all(); for (const n of m.keys()) if (n !== item && mine.has(n)) m.delete(n); return m; };
    for (const p of await gatherAll(() => have(item) >= until ? [] : o.handmade.raw(bot.registry, [{ item, count: until }], use()), io, true)) log("info", p); if (have(item) >= until || native(item) && canGet(item)) return;
    const n = Math.min(until - have(item), makeable(item, until - have(item), use())); if (n > 0) await make(item, n, io);
  }
  // How many of an item what it carries is enough for, when nobody can find a part of it.
  function makeable(item, count, from = all()) { for (let n = count; n > 0; n = n > 8 ? n >> 1 : n - 1) { try { const l = o.handmade.raw(bot.registry, [{ item, count: n }], from); if (l.every(r => !r.cannot && canGet(r.item))) return n; } catch { return 0; } } return 0; }
  return { trip, kitUp, gatherFor, makeable, possible, hunt, goOut, get, wander, points, landed: () => where.landed, junk: want => bag.junk(bot, { keep: useful(), want, plain: o.plain, need: needCount }) };
}
module.exports = { createAlone };
