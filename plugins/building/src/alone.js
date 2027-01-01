// A crew on its own (build setting "alone"): no storage, no Crafting, no help from bots outside it. A
// builder goes out, makes its tools from nothing, hunts something to eat, mines the raw things, crafts
// them on the spot (handmade.js), and carries them back to the build.
const { Vec3 } = require("vec3");
const { digBlock } = require("./dig"), { native } = require("./travel"), kit = require("./kit"), bag = require("./bag"), starts = require("./starts"), { explain } = require("./unmet");
const MEAT = ["cow", "mooshroom", "pig", "sheep", "rabbit"];
const FROM = { leather: ["cow", "mooshroom"], white_wool: ["sheep"], feather: ["chicken"], rabbit_hide: ["rabbit"], string: ["spider"] };   // what only animals give, and spiders at night
const words = n => String(n).replace(/_/g, " "), sleep = ms => new Promise(r => setTimeout(r, ms));
const FOOD_LOW = 40, FOOD_FULL = 100;   // food points it carries

// o: { bot, id, settings(), team, travel, lib, goals, shared(), log, handmade, box, io(): { check, interrupted, say }, carried(), teleport(cmd), canReturn(), scale }
const LIMITS = { trip: 25 * 60000, nether: 50 * 60000 };   // of gathering, for the build; with something from the Nether on the list it has to get there first
const inNether = n => native(n) === "the_nether", PORTAL = ["obsidian", "flint_and_steel", "flint", "bucket", "water_bucket", "lava_bucket", "golden_boots", "golden_helmet"];   // PORTAL: what a way there takes, it stays in the bag meanwhile
function createAlone(o) {
  const { bot, id, settings, team, travel, lib, goals } = o, scale = o.scale || 1, log = o.log || (() => {});
  const T = lib("teleport"), nap = ms => sleep(ms * scale);
  const have = n => o.carried(n), all = () => new Map(bot.inventory.items().map(i => [i.name, have(i.name)]).filter(([, n]) => n > 0));
  const making = () => team.making ||= new Map();
  const where = { eating: false, trip: null, landed: false, out: null, gear: false, tool: false, sell: null };   // landed: out there by /rtp, Gathering may use it again to move on · out: the world this trip is in · gear: it is out for its own gear · tool: it is making itself a pickaxe
  // A trip is over when the bot dies on the way or something brings it home (Combat & safety does both).
  // Whatever it was walking to is in another world then, and at a build in the sky that is a walk off the edge.
  // It is over as well when the bot starves with nothing to eat: no health comes back then, and mining waits for
  // that (it stood there with half a heart). Food comes first, then a new trip.
  // One or two raw chops don't end that: a bot at 0 ate them and went straight on mining. So it has to
  // carry enough for most of a full bar, and badly hurt enough to heal at all.
  const bar = () => typeof bot.food === "number" ? bot.food : 20;
  // With nothing at all in its bag it goes at half a bar: a hunt takes a while, and at night it may find nothing.
  const starving = (food = true) => !!bot.entity && !!settings().alone && !where.eating && (bot.health ?? 20) > 0 && (bar() <= (points() || !food ? 6 : 10) && (bar() + points() < 14 || o.wantsFood?.() && points() < 6) || (bot.health ?? 20) <= 8 && bar() < 18 && bar() + points() < 18);
  const low = () => bar() + points() < 20;
  // Whatever it has goes in first, also raw. Auto eat does it, by its own rules.
  async function eatUp(io, to = 18) { const A = o.shared().autoeat; for (let n = 0; n < 12 && bar() < to && A?.eatNow; n++) { io.check(); try { if (!await A.eatNow(bot)) break; } catch { await nap(1000); } } }
  // No way into a mine with next to no health: it eats and waits for it to come back, as long as that is going to happen.
  async function healed(io) {
    if ((bot.health ?? 20) >= 12) return; await eatUp(io); if (bar() < 18) return; io.say("waiting for its health to come back"); try { bot.clearControlStates?.(); } catch {}
    for (let n = 0, h = bot.health, still = 0; n < 60 && bot.entity && bot.health < 14 && bar() >= 18 && still < 10; n++) { await nap(2000); io.check(); still = bot.health > h ? 0 : still + 1; h = bot.health; }
  }
  // On its way to the Nether and back it is in one of two worlds.
  const strayed = () => { if (!where.out || !bot.entity) return false; const w = travel.worldOf(bot); return w !== where.out && !(where.nether && (w === "the_nether" || w === "overworld")); };
  function watched(io) {
    if (io.gone) return io; const born = o.deaths?.() || 0;
    const gone = () => (o.deaths?.() || 0) !== born ? "it died on the way" : strayed() ? "it was brought back from its trip" : starving() ? "it has nothing left to eat" : null;
    return { ...io, gone, interrupted: () => io.interrupted() || !!gone(), check() { io.check(); const why = gone(); if (why) throw Object.assign(new Error(why), { hold: true, gone: true, starving: /to eat/.test(why) }); } };
  }

  const distBox = () => { const p = bot.entity.position, b = o.box; return Math.hypot(Math.max(b.x1 - p.x, 0, p.x - b.x2), Math.max(b.z1 - p.z, 0, p.z - b.z2)); };
  // On foot to a fresh place, not too near the build: nothing is dug up around it.
  async function wander(io, far = 130, what = "walking to a place to mine") {
    const p0 = bot.entity.position.clone(), s = settings(), same = !s.dimension || travel.worldOf(bot) === s.dimension, max = Math.max(200, (s.hikeMax || 0) * 0.6), c = same ? { x: (o.box.x1 + o.box.x2) / 2, z: (o.box.z1 + o.box.z2) / 2 } : bot.entity.position;
    for (let i = 0; i < 5; i++) {
      const a = Math.random() * Math.PI * 2, r = same ? Math.min(max, distBox() + far + Math.random() * 60) : far, to = same && distBox() > max ? c : bot.entity.position;
      io.say(what); await lib("hike").hike(bot, { x: Math.floor((to === c ? c.x : to.x) + Math.cos(a) * (to === c ? r : far)), y: null, z: Math.floor((to === c ? c.z : to.z) + Math.sin(a) * (to === c ? r : far)) }, { within: 12, tries: 3, quiet: !same || distBox() > 96 ? 0 : 96, interrupted: io.interrupted, goals });
      io.check(); if (bot.entity.position.distanceTo(p0) > Math.min(30, far * 0.6) && (!same || distBox() >= 100)) return true;
    }
    return !same || distBox() >= 100;
  }
  // To where raw materials are: by /rtp when it can get back from anywhere, else on foot around the build.
  async function goOut(world, io) {
    io = watched(io); where.out = null; where.nether = false; await leave(world, io); where.out = travel.worldOf(bot);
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
  // Out of the Nether again, for all that is done in the overworld: other materials, hunting, a table and furnaces.
  async function backOver(io) {
    if (travel.worldOf(bot) !== "the_nether") { where.nether = false; return; }
    const s = settings(), r = await travel.toOverworld(bot, id, s, { interrupted: io.interrupted, say: io.say, memo: team.exits ||= {}, home: null }); io.check();
    if (!r.ok) throw Object.assign(new Error(`couldn't get out of the Nether. ${r.why}`), { stayed: true }); where.landed = r.landed; where.nether = false;
  }
  // by: when it has to be over, for something it may never find.
  async function get(item, count, io, by = Infinity) {
    if (starts.isStart(item)) return seek(item, count, io, by);
    if (item === "flint" && o.handmade?.sift) {
      const until = have(item) + count; io = watched(io);
      for (let i = 0; i < 3 && have(item) < until && Date.now() < by; i++) {
        if (have("gravel") < 8) await get("gravel", 8 - have("gravel"), io, by); if (have(item) >= until) return;
        try { await dryLand(io); await o.handmade.sift(bot, until - have(item), { say: t => io.say(t), check: io.check }); } catch (e) { io.check(); if (!e.noRoom) throw e; if (!await clearRoom(io)) await wander(io, 20); }
      }
      if (have(item) < until) throw new Error("found too little flint in the gravel"); return;
    }
    const G = o.shared().gathering; if (!G?.collect) throw new Error("the crew needs the Gathering plugin to mine for itself"); io = watched(io);
    const until = have(item) + count, made = {}, far = inNether(item); let why = "";
    for (let i = 0, full = 0; i < 4 && have(item) < until && Date.now() < by; i++) {
      io.check(); if (!where.tool && o.handmade?.canDig && !o.handmade.canDig(bot, item)) await basics(io);   // it broke or got lost on the way: nothing goes on without one
      await healed(io); await makeRoom(io); io.say(`getting ${until - have(item)} ${words(item)}`);
      if (far) where.nether = where.far = true;   // each time: what came in between may have been in the overworld
      const had = have(item), t0 = Date.now(), stop = setInterval(() => { if (io.gone()) { clearInterval(stop); G.cancelCollect?.(id, io.gone()); } }, 250);   // it would start all over with bare hands, from wherever the bot is
      const r = await G.collect(id, { item, count: until - have(item), reason: "base building", where: where.landed ? "rtp" : "here", there: true, keep: true, hold: true, rescue: canJump() ? settings().rtpCommand : null, timeoutMs: Math.max(30000, Math.min(where.landed ? 45 * 60000 : 10 * 60000, by - Date.now())) }).finally(() => clearInterval(stop));
      io.check(); o.pace?.note(item, (Date.now() - t0) / 1000, have(item) - had); why = r?.message || ""; if (have(item) >= until) return;
      // Gathering says at once which tool it lacks ("it needs a stone shovel for snowball"): made then, as asking again brings the same answer. A new one can get lost too, but not for ever.
      const tool = /\bneeds an? (flint and steel|\w+ (?:pickaxe|shovel|axe|hoe))\b/.exec(why)?.[1].replace(/ /g, "_");
      if (tool) { if (made[tool] >= 3 || where.making?.has(tool) || !o.handmade?.make || !/^((wooden|stone|iron|diamond)_|flint_and_steel$)/.test(tool)) break; made[tool] = (made[tool] || 0) + 1; log("info", `makes itself a ${words(tool)} for ${words(item)} first`); (where.making ||= new Set()).add(tool); try { await make(tool, 1, io); } finally { where.making.delete(tool); } if (far) await bucket(io); i--; continue; }
      // A bag that filled up on the way is no reason to give up: emptied, it goes on from there.
      if (bot.inventory.emptySlotCount() < 3 && full++ < 20) { await makeRoom(io); if (bot.inventory.emptySlotCount() >= 3) { i--; continue; } }
      if (!where.landed && travel.worldOf(bot) !== "the_nether") await wander(io); else await nap(3000);
    }
    if (have(item) < until) throw new Error(`couldn't get enough ${words(item)}${why ? ` (${why})` : ""}`);
  }
  // With a bucket of water Gathering makes the obsidian for a portal from lava, instead of looking for some. It goes without as well.
  async function bucket(io) {
    if (have("obsidian") >= 10 || have("water_bucket")) return;
    try { await make("water_bucket", 1, io, Date.now() + 5 * 60000); } catch (e) { io.check(); if (e.cancelled || e.hold) throw e; log("info", `a bucket of water for the way to the Nether: ${e.message}`); }
  }
  // Potatoes and carrots grow in the fields of villages. village(): the plants of that kind close by, at a place with a village's things
  // around, so that no player's field is touched.
  function village(item) {
    const reg = bot.registry, find = (names, point, far, count) => { const ids = names.map(n => reg.blocksByName[n]?.id).filter(x => x !== undefined); try { return lib("finder").findBlocks(bot, { matching: ids, point, maxDistance: far, count }); } catch { return []; } };
    return find([starts.PLANTS[item]], bot.entity.position, 128, 64).find(p => find(["bell", "hay_block", "composter"], p, 48, 1).length) || null;
  }
  // A village's fields lie all around it, often beyond what is loaded from where the bot landed. So when it sees a bell but
  // no such field, it walks up to the bell and looks again, once for each.
  const rung = new Set();
  async function closer(io) {
    const reg = bot.registry, id_ = reg.blocksByName.bell?.id; if (id_ === undefined) return false; let l = []; try { l = lib("finder").findBlocks(bot, { matching: [id_], point: bot.entity.position, maxDistance: 128, count: 4 }); } catch {}
    const p = l[0], k = p && `${p.x},${p.y},${p.z}`; if (!p || rung.has(k)) return false; rung.add(k); if (rung.size > 200) rung.delete(rung.values().next().value); if (p.distanceTo(bot.entity.position) < 24) return false;
    io.say("looking around a village"); try { await travel.walk(bot, new goals.GoalNear(p.x, p.y, p.z, 8), "the village", 90000, io.interrupted); } catch { io.check(); } await nap(2000); io.check(); return true;
  }
  async function pick(item, count, io) {
    const G = o.shared().gathering; if (!G?.collect || count < 1) return 0; let p = village(item); if (!p && await closer(watched(io))) p = village(item); if (!p) return 0; const had = have(item); io = watched(io); io.say(`getting ${words(item)} from a village`); log("info", `sees ${words(starts.PLANTS[item])} in a village, to plant at home`);
    try { await travel.walk(bot, new goals.GoalNear(p.x, p.y, p.z, 6), "the field", 90000, io.interrupted); } catch { io.check(); }
    const stop = setInterval(() => { if (io.gone()) { clearInterval(stop); G.cancelCollect?.(id, io.gone()); } }, 250);
    await G.collect(id, { item, count, reason: "base building", where: "here", there: true, keep: true, hold: true, timeoutMs: 4 * 60000 }).finally(() => clearInterval(stop)); io.check(); return have(item) - had;
  }
  // A trip just for them: a few random places, a look around at each. It looks for both at every place, so what the search for
  // potatoes went through isn't gone through again for carrots. And a trip that also brings something else looks at few places
  // only: others wait for the rest of it.
  async function seek(item, count, io, by) {
    const until = have(item) + count; io = watched(io);
    const most = o.sold?.(item) || where.mixed ? starts.PLACES : starts.MORE;
    for (let i = 0; (where.places || 0) < most && have(item) < until && Date.now() < by; i++) {
      where.places = (where.places || 0) + 1;
      if (i) { if (!where.landed) break; await goOut("overworld", io); } io.say(`looking for a village with ${words(starts.PLANTS[item])}`); await nap(4000); io.check();
      await pick(item, until - have(item), io); await glean(io, [item]); if (have(item) - until + count >= Math.max(starts.ENOUGH, count / 3)) break;   // planted first: the crew sends somebody again if that is too few
    }
    if (have(item) < until) throw new Error(have(item) >= starts.ENOUGH ? `${have(item)} ${words(item)} get planted first` : `found no village with ${words(starts.PLANTS[item])}`);
  }
  // Out there for something else: if there is such a field in sight, it takes a few along.
  async function glean(io, but = []) {
    for (const x of o.starts?.() || []) if (!but.includes(x.item) && have(x.item) < x.count) try { await pick(x.item, x.count - have(x.item), io); } catch (e) { io.check(); if (e.cancelled || e.hold) throw e; log("info", `${words(x.item)}: ${e.message}`); }
  }
  const byBuild = () => (!settings().dimension || travel.worldOf(bot) === settings().dimension) && distBox() < 96;
  // Plain rock with nothing wet beside it, no sand that would come down, and not what it stands on.
  const diggable = q => { const name = q => bot.blockAt(q)?.name || ""; return lib("hike").NATURAL.test(name(q)) && !/sand$|gravel|concrete_powder/.test(name(q.offset(0, 1, 0))) && ![[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, -1]].some(([x, y, z]) => /water|lava/.test(name(q.offset(x, y, z)))); };
  async function digAway(q, io) {
    io.check(); const b = bot.blockAt(q); if (!b || !diggable(q)) return false;
    try { const t = bot.pathfinder.bestHarvestTool(b); if (t && bot.heldItem?.slot !== t.slot) await bot.equip(t, "hand"); await digBlock(bot, b, true); return true; } catch { io.check(); return false; }
  }
  // Everything that takes part in what this bot is after: the build, what it was sent for, its own gear.
  const needCount = item => item === where.sell ? Infinity : o.needCount?.(item) || 0;   // where.sell: what it gathers right now to sell
  const useful = () => bag.useful(bot.registry, [...new Set([...(o.needs?.() || []), ...(making().get(id)?.keys() || []), ...kit.missing(bot), ...(where.sell ? [where.sell] : [])])].map(item => ({ item, count: 1 })), o.handmade?.plan || (() => ({ raw: new Map(), steps: [] })));
  // A full bag stops all mining and crafting, so what it can't use goes first. Not by the build: it would lie about there.
  // For its own gear and tools, and for `craft`, what it is about to make, materials for the build go too.
  const FULL = "its bag is full of what the build still needs, so that goes home first";
  async function makeRoom(io, want = 6, craft = null) {
    const keeps = () => where.far ? new Set([...useful(), ...PORTAL]) : useful();
    if (where.tool && !where.gear) want = Math.min(want, 4);
    if (bot.inventory.emptySlotCount() >= want || byBuild() && !craft) return;
    const forTrip = !where.gear && !where.tool && !craft && where.trip, hard = where.gear || where.tool || !!craft || !!forTrip, spare = craft ? bag.useful(bot.registry, [{ item: craft, count: 1 }], o.handmade.plan) : undefined, done = n => needCount(n) > 0 && !o.handmade?.isRaw?.(n), last = where.tool && !o.handmade?.canDig?.(bot, "cobblestone");
    const list = bag.junk(bot, { keep: keeps(), want: craft || where.tool && !where.gear ? want : want + 4, plain: o.plain, stoneToo: hard && !forTrip, need: needCount, hard, spare, done, last, trip: forTrip || null });
    if (!list.length) { if (hard && !where.tool && !craft && bot.inventory.emptySlotCount() < 3 && bag.planned(bot, bot.inventory.items().filter(o.plain), needCount).size > 8) throw Object.assign(new Error(FULL), { full: true }); return; }
    io.say("throwing away what it can't use"); const side = async (dx, dz) => { const p = bot.entity.position.floored(); for (let k = 1; k <= 3; k++) for (const dy of [1, 0]) await digAway(p.offset(dx * k, dy, dz * k), io); };
    const gone = [], keep = keeps(), n = await bag.empty(bot, list, { check: io.check, clear: side, plain: o.plain, gone }), why = craft ? `to make ${words(craft)}` : where.tool ? "to make a tool" : where.gear ? "for its own gear" : forTrip ? `for ${[...forTrip].slice(0, 3).map(words).join(", ")}` : "for what it gets here";
    if (n) log("info", `threw ${n} stacks away to have room ${why}: ${bag.told(gone, { need: needCount, keep })}`);
  }
  // Down in a narrow mine there is no spot for a table and furnaces: it takes the plain rock around itself out.
  async function clearRoom(io) {
    if (byBuild()) return false;
    // Only until there is a spot, for a minute at most, and nothing that takes it long: with a broken pickaxe sixteen blocks of
    // deepslate by hand took a quarter of an hour, in water five times that (two bots stood there for good).
    const p = bot.entity.position.floored(), end = Date.now() + 60000 * scale, spot = () => (o.handmade?.spots?.(bot).length || 0) > 0, slow = q => { try { const b = bot.blockAt(q), t = bot.pathfinder.bestHarvestTool(b); return b.digTime(t?.type ?? null, false, !!bot.entity.isInWater, !bot.entity.onGround, t?.enchants || [], bot.entity.effects) > 8000; } catch { return false; } }; let dug = 0;
    for (const dy of [1, 0]) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) { if (dug && spot() || Date.now() > end) return dug > 0; if (!diggable(p.offset(dx, dy, dz)) || slow(p.offset(dx, dy, dz))) continue; io.say("making room for the crafting table"); if (await digAway(p.offset(dx, dy, dz), io)) dug++; }
    return dug > 0;
  }
  const WET = /water|lava|kelp|seagrass|bubble_column/, wet = (p = bot.entity.position) => [0, 1].some(dy => { const b = bot.blockAt(p.offset(0, dy + 0.1, 0)); return !!b && (WET.test(b.name) || /true/.test(b.getProperties?.()?.waterlogged)); });
  // Bobbing up out of it for a moment is no dry ground.
  const afloat = () => wet() || !bot.entity.onGround && [-0.4, -1].every(y => /water|kelp|seagrass|bubble/.test(bot.blockAt(bot.entity.position.offset(0, y, 0))?.name || ""));
  // Lava, fire and magma: is any within a block of a place, or beside the straight way there? Looks once per cell.
  function burning() {
    const seen = new Map(), cell = q => { const k = `${q.x},${q.y},${q.z}`; let v = seen.get(k); if (v === undefined) seen.set(k, v = /lava|fire|magma/.test(bot.blockAt(q)?.name || "")); return v; };
    const near = p => { const q = p.floored(); for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) if (cell(q.offset(dx, dy, dz))) return true; return false; };
    return { near, between: q => { const a = bot.entity.position, d = q.offset(0.5, 0, 0.5).minus(a), n = Math.ceil(d.norm()); for (let i = 1; i <= n; i++) if (near(a.plus(d.scaled(i / n)))) return true; return false; } };
  }
  // Crafting takes a while, and in water that is long enough to drown: up for air first, then to the nearest dry ground.
  // stay: only by swimming, never off to somewhere else.
  async function dryLand(io, stay = false) {
    if (bot.pathfinder?.goal) { bot.pathfinder.setGoal(null); bot.clearControlStates?.(); await sleep(300); }   // nothing left over that walks it on, back in
    for (let i = 0; i < 4 && afloat(); i++) {
      io.check(); io.say("getting out of the water first"); const under = () => WET.test(bot.blockAt(bot.entity.position.offset(0, 1.62, 0))?.name || "");
      try { for (let n = 0; n < 100 && under(); n++) { bot.setControlState("jump", true); await sleep(100); io.check(); } } finally { bot.setControlState("jump", false); }
      const p = bot.entity.position.floored(), l = [], hot = burning(), solid = q => bot.blockAt(q)?.boundingBox === "block", free = q => { const b = bot.blockAt(q); return !!b && b.boundingBox === "empty" && !WET.test(b.name); };
      for (let dx = -24; dx <= 24; dx++) for (let dz = -24; dz <= 24; dz++) for (let dy = 5; dy >= -3; dy--) { const q = p.offset(dx, dy, dz); if (!free(q)) continue; if (free(q.offset(0, 1, 0)) && solid(q.offset(0, -1, 0))) { if (!hot.near(q)) l.push(q); break; } }
      if (!l.length && !/lava/.test(bot.blockAt(p)?.name || "") && await swimFar(io)) continue;   // open sea: on until land comes near, then look again
      l.sort((a, b) => a.distanceTo(p) - b.distanceTo(p)); let there = false; if (await swimAshore(io)) { await sleep(300); if (!afloat()) { if (stay) return; continue; } }
      const inLava = () => [0, 1].some(y => /lava/.test(bot.blockAt(bot.entity.position.offset(0, y + 0.1, 0))?.name || "")), open = inLava() ? l : l.filter(q => !hot.between(q)), way = open.length ? open : l;
      // Straight at it, as a swimmer does: the pathfinder often knows no way out of the water. On foot only when that fails.
      for (const q of [way[0], way[8], way[40]].filter(Boolean)) {
        const end = Date.now() + 4000 + q.distanceTo(p) * 1000;
        if (inLava() || !hot.between(q)) try { while ((wet() || Math.hypot(q.x + 0.5 - bot.entity.position.x, q.z + 0.5 - bot.entity.position.z) > 0.4) && Date.now() < end) { io.check(); await bot.lookAt(q.offset(0.5, 1.6, 0.5), true); bot.setControlState("forward", true); bot.setControlState("jump", wet()); await sleep(50); } } finally { for (const c of ["forward", "jump"]) bot.setControlState(c, false); }
        if (wet()) try { await travel.walk(bot, new goals.GoalNear(q.x, q.y, q.z, 0), "dry ground", 25000, io.interrupted); } catch { io.check(); }
        await sleep(300); if (!wet()) { there = true; break; }
      }
      // The land it sees may be out of reach, on a cliff or behind a wall: then on to other shores.
      if (!there && afloat() && !/lava/.test(bot.blockAt(bot.entity.position)?.name || "")) await swimFar(io, stay ? 60000 : 2 * 60000);
      if (stay) { if (there || i) return; continue; } if (!there) { if (where.landed) await goOut("overworld", io); else await wander(io, 60); }
    }
    if (wet()) throw new Error("stands in water and found no dry ground");
  }
  // The way ashore, cell by cell: along the surface, up onto the bank, and only when there is no such way a few cells under water.
  // Land in sight is of no use when a wall or a cliff is in between.
  function shoreWay(dive = 0) {
    const facts = new Map(), of = (x, y, z) => { const k = `${x},${y},${z}`; let f = facts.get(k); if (f === undefined) { const b = bot.blockAt(new Vec3(x, y, z), false); facts.set(k, f = !b ? null : { open: b.boundingBox === "empty" && !/lava|fire|cobweb|powder_snow/.test(b.name), wet: WET.test(b.name) && !/lava/.test(b.name), solid: b.boundingBox === "block" && !/magma|cactus|campfire/.test(b.name) }); } return f; };
    const fits = (x, y, z) => of(x, y, z)?.open && of(x, y + 1, z)?.open, hot = burning(), s = bot.entity.position.floored(); if (!fits(s.x, s.y, s.z)) s.y++; if (!fits(s.x, s.y, s.z)) return null;
    const list = [{ x: s.x, y: s.y, z: s.z, from: null, under: 0, fell: 0 }], had = new Set([`${s.x},${s.y},${s.z}`]);
    for (let i = 0; i < list.length && i < 9000; i++) {
      const c = list[i], swims = of(c.x, c.y, c.z).wet, stands = !!of(c.x, c.y - 1, c.z)?.solid;
      if (i && stands && !swims && !of(c.x, c.y + 1, c.z).wet && !hot.near(new Vec3(c.x, c.y, c.z))) { const way = []; for (let n = c; n.from; n = n.from) way.unshift(new Vec3(n.x, n.y, n.z)); return way; }
      const add = (x, y, z, fell = 0) => { const k = `${x},${y},${z}`; if (had.has(k) || Math.hypot(x - s.x, z - s.z) > 48 || !fits(x, y, z)) return; const under = of(x, y + 1, z).wet ? c.under + 1 : 0; if (under > dive && !(x === s.x && z === s.z)) return; had.add(k); list.push({ x, y, z, from: c, under, fell }); };
      if (swims) add(c.x, c.y + 1, c.z);
      if (swims || stands || of(c.x, c.y - 1, c.z)?.wet) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { add(c.x + dx, c.y, c.z + dz); if (of(c.x, c.y + 2, c.z)?.open) add(c.x + dx, c.y + 1, c.z + dz); }
      if (!stands && c.fell < 3) add(c.x, c.y - 1, c.z, of(c.x, c.y - 1, c.z)?.wet ? 0 : c.fell + 1);
    }
    return null;
  }
  async function swimAshore(io) {
    for (let k = 0; k < 2; k++) {
      const way = shoreWay() || shoreWay(8); if (!way) return false; let ok = true;
      try {
        for (const c of way) {
          const me = () => bot.entity.position, off = () => Math.hypot(c.x + 0.5 - me().x, c.z + 0.5 - me().z), last = c === way[way.length - 1], there = () => off() < (last ? 0.3 : 0.45) && me().y > c.y - 0.9 && me().y < c.y + 1.3;
          for (const end = Date.now() + 4000; !there() && Date.now() < end;) { io.check(); await bot.lookAt(new Vec3(c.x + 0.5, me().y + 1.62, c.z + 0.5), true); bot.setControlState("forward", off() > 0.2); bot.setControlState("jump", wet() || me().y < c.y - 0.1); await sleep(50); }
          if (!there()) { ok = false; break; }
        }
      } finally { for (const c of ["forward", "jump"]) bot.setControlState(c, false); }
      if (ok) { await sleep(200); if (!afloat()) return true; }
    }
    return !afloat();
  }
  // Out at sea nothing works: a teleport wants it to stand still, and it bobs. So it swims, straight on or to the nearest
  // land in sight, until there is some close by. false: none after five minutes, or it gets nowhere.
  async function swimFar(io, ms = 5 * 60000) {
    const end = Date.now() + ms, from = bot.entity.position.clone(); let turn = bot.entity.yaw, looked = 0, goal = null, last = from.clone(), lastAt = Date.now(), stuck = 0;
    const dry = q => { const c = bot.blockAt(q.offset(0, -1, 0)); if (c?.boundingBox !== "block" || /magma/.test(c.name)) return false; const a = bot.blockAt(q), b = bot.blockAt(q.offset(0, 1, 0)); return !!a && !!b && a.boundingBox === "empty" && !WET.test(a.name) && b.boundingBox === "empty"; };
    const coast = () => { const p = bot.entity.position.floored(); for (let r = 4; r <= 72; r += 4) for (let k = -r; k < r; k += 4) for (const [dx, dz] of [[k, -r], [r, k], [-k, r], [-r, -k]]) { if (!bot.blockAt(p.offset(dx, 0, dz))) continue; for (let dy = 4; dy >= 0; dy--) if (dry(p.offset(dx, dy, dz))) return p.offset(dx, dy, dz); } return null; };
    io.say("swimming to look for land"); log("info", "is out at sea, so it swims until it finds land");
    try {
      while (Date.now() < end && afloat()) {
        io.check(); const p = bot.entity.position; if (Date.now() - looked > 6000) { looked = Date.now(); goal = coast(); if (goal && goal.distanceTo(p) < 20) return true; }
        if (goal) turn = Math.atan2(-(goal.x + 0.5 - p.x), -(goal.z + 0.5 - p.z));
        if (Date.now() - lastAt > 5000) { if (p.distanceTo(last) < 3) { if (++stuck > 6) return false; turn += Math.PI / 2; goal = null; looked = Date.now(); } last = p.clone(); lastAt = Date.now(); }
        await bot.look(turn, 0, true); bot.setControlState("forward", true); bot.setControlState("sprint", true); bot.setControlState("jump", true); await sleep(100);
      }
    } finally { for (const c of ["forward", "sprint", "jump"]) bot.setControlState(c, false); }
    return !afloat();
  }
  // Before it stands still for a while, as for a teleport: that lets go of all keys, and in deep water it sinks and
  // drowns (live, 2026-12-29, twice). Up for air and to land if there is any near. Standing in shallow water is fine.
  const deep = () => { const at = y => WET.test(bot.blockAt(bot.entity.position.offset(0, y, 0))?.name || ""); return at(1.62) || !bot.entity.onGround && (at(0.1) || at(-0.4)) && at(-1); };
  let jumpedAt = 0;
  async function ashore(io) {
    if (!bot.entity || !deep()) return true; await dryLand(watched(io), true); if (!deep()) return true;
    // No land in reach: /home and /tpa want it to stand still, and one bot bobbed about for twelve minutes asking for them
    //. /rtp often goes at once, and where it lands there is ground. Never away from the build.
    const s = settings(), rtp = s.rtpCommand; if (!rtp || T.missing(bot, rtp) || !o.canReturn() || distBox() < 96 && travel.worldOf(bot) === (s.dimension || travel.worldOf(bot)) || travel.worldOf(bot) !== "overworld" || Date.now() - jumpedAt < 25000) return false;
    jumpedAt = Date.now(); log("info", `finds no way out of the water here, so it uses ${rtp}`);
    if (await T.teleportStill(bot, rtp, { waitMs: (s.returnWaitSeconds + 10) * 1000, minDistance: 32, interrupted: io.interrupted })) { await travel.settle(bot); io.check(); if (deep()) await dryLand(watched(io), true); }
    return !!bot.entity && !deep();
  }
  // Free slots that making something takes: everything made on the way there needs one, before it is used up again.
  function slotsFor(item, count) { try { return Math.min(5, 1 + new Set(o.handmade.plan(bot.registry, [{ item, count }], all()).steps.map(s => s.item)).size); } catch { return 2; } }
  // Crafts right here; with no room for the table it walks a little and tries again.
  async function make(item, count, io, by = Infinity) {   // by: until when it may go for what turns out to be lacking
    for (let i = 0; ; i++) {
      try { await dryLand(io); await makeRoom(io, 4); await makeRoom(io, slotsFor(item, count), item); await o.handmade.tidy?.(bot, { check: io.check }); if (wet()) await dryLand(io); io.say(`making ${count} ${words(item)}`); return await o.handmade.make(bot, item, count, { say: t => io.say(t), check: io.check }); }
      catch (e) {
        io.check(); if (e.cancelled || e.hold || i >= (e.noWater ? 8 : 3)) throw e;
        if (e.lacking) { if (e.lacking.some(r => r.cannot) || Date.now() >= by) throw e; for (const r of e.lacking) await (FROM[r.item] ? huntFor : get)(r.item, r.count, io, by); continue; }
        if (e.noRoom && i < 1 && await clearRoom(io)) continue;
        log("info", `couldn't make ${words(item)} here (${e.message}), trying ${e.noWater ? "somewhere else" : "a few steps further"}`);
        if (e.noWater && where.landed && i % 2 || e.noRoom && i !== 1 && canJump()) await goOut("overworld", io); else await wander(io, e.noWater ? 80 : 20);
      }
    }
  }

  // ---- Something to eat
  const points = () => bot.inventory.items().reduce((n, i) => n + (i.name === "chicken" || bot.torikPlants?.().has(i.name) || /rotten|spider_eye|poison|puffer|suspicious|chorus/.test(i.name) ? 0 : (bot.registry.foodsByName?.[i.name]?.foodPoints || 0) * i.count), 0);
  const lamb = e => (e.height || 1) < (e.name === "chicken" || e.name === "rabbit" ? 0.3 : 0.75);   // the young leave nothing
  const named = e => { try { return !!e.getCustomName?.(); } catch { return true; } };
  // want: { item, count } instead of something to eat. What it eats comes along with that anyway.
  // Half dead and nothing to eat, in the dark: zombies get it before it finds an animal. It waits at the base for the day.
  const weakAtNight = () => !!settings().alone && (bot.health ?? 20) <= 8 && !points() && bot.time?.isDay === false;
  const NO_LUCK = 3 * 60000;
  // Meat needs a free slot. One bot killed animals for half an hour at 0 food and couldn't pick anything up: every slot was
  // taken, six of them by planks. First what it has no use for, then building material that is easy to get
  // again, the smallest stacks first. This one rule goes before "never what the plan still takes".
  const EASY = [/_planks$/, /_slab$/, /_(stairs|wall|log)$/, /^(cobble|stone|dirt|deepslate|end_stone)/, /./];
  async function roomToEat(io, want = 2, here = false) {   // here: also at the build, when somebody there has food for it. A starving one doesn't care where it is.
    if (bot.inventory.emptySlotCount() >= want || byBuild() && !here && bar() > 6) return;
    const list = bag.junk(bot, { keep: useful(), want, plain: o.plain, stoneToo: true, need: needCount }).slice(0, 6), rank = i => EASY.findIndex(r => r.test(i.name));
    const more = want - bot.inventory.emptySlotCount() - list.length;
    if (more > 0) list.push(...bot.inventory.items().filter(i => o.plain(i) && !list.includes(i) && !kit.isGear(i.name) && !bot.registry.foodsByName?.[i.name] && !/^(diamond|iron_ingot|raw_iron|crafting_table|water_bucket|coal|charcoal)$/.test(i.name)).sort((a, b) => rank(a) - rank(b) || a.count - b.count).slice(0, more));
    if (!list.length) return; io.say("making room for something to eat"); const gone = [], keep = useful(), n = await bag.empty(bot, list, { check: io.check, plain: o.plain, gone });
    if (n) log("info", `put ${n} stacks down to have room for meat: ${bag.told(gone, { need: needCount, keep })}`);
  }
  async function hunt(io, ms = 6 * 60000, want = null, goal = FOOD_FULL, search = true) {   // search false: only what is in sight from here
    const end = Date.now() + ms * scale, skip = new Set(), kinds = want ? FROM[want.item] : MEAT, until = want ? have(want.item) + want.count : 0; let dry = 0, best = want ? have(want.item) : points(), luck = Date.now(); const kind = e => kinds.includes(e.name) || !want && e.name === "chicken" && bar() <= 6;   // raw it is worth little, so only for a bot that needs it
    while ((want ? have(want.item) < until : points() < goal) && Date.now() < end && dry < 4) {
      if (!want) await roomToEat(io);
      if (weakAtNight() && o.canReturn()) throw Object.assign(new Error("it is too badly hurt to hunt at night"), { hold: true, gone: true, starving: true });
      io.check(); const me = bot.entity.position, got = want ? have(want.item) : points();
      // Three minutes without getting anything: there is nothing here, or nothing it can reach. One bot looked for fifteen.
      if (got > best) { best = got; luck = Date.now(); } else if (Date.now() - luck > NO_LUCK * scale) break;
      // What it needs right now goes in at once, not only when the hunt is over. With enough for a start it doesn't go looking for more.
      if (!want && bar() < 12 && got >= 3) await eatUp(io);
      const hot = burning(), e = Object.values(bot.entities).filter(e => kind(e) && !lamb(e) && !skip.has(e.id) && !named(e) && e.position.distanceTo(me) < 64 && !hot.near(e.position)).sort((a, b) => (a.name === "chicken") - (b.name === "chicken") || a.position.distanceTo(me) - b.position.distanceTo(me))[0];
      if (!e && (!search || !want && points() >= FOOD_LOW)) break; if (!e) { dry++; await wander(io, 60, want?.item === "string" ? "looking for spiders" : "looking for animals"); continue; }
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
    const until = have(item) + count, night = item === "string";
    if (night && (bot.time?.isDay || kit.bare(bot).length)) throw new Error(bot.time?.isDay ? "string comes from spiders, and those only come out at night" : "it goes after spiders only with armor on");
    for (let i = 0; i < (night ? 2 : 6) && have(item) < until; i++) { if (i) { if (!where.landed && !canJump()) break; await goOut("overworld", io); } await hunt(io, 8 * 60000, { item, count: until - have(item) }); }
    if (have(item) < until) throw new Error(`found too few ${night ? "spiders" : "animals"} for ${count} ${words(item)}`);
  }
  // Any wood will do for most things: the kind that grows here, the most of it first.
  function woodHere() {
    const reg = bot.registry, ids = new Map(Object.values(reg.blocksByName).filter(b => /^(?!stripped).*_log$/.test(b.name)).map(b => [b.id, b.name])), n = {};
    try { for (const p of lib("finder").findBlocks(bot, { matching: [...ids.keys()], point: bot.entity.position, maxDistance: 64, count: 200 })) { const k = bot.blockAt(p)?.name; if (k) n[k] = (n[k] || 0) + 1; } } catch {}
    return Object.keys(n).sort((a, b) => n[b] - n[a])[0] || null;
  }
  // What it can get by itself at all. The rest only the user can bring.
  // Things that a block does drop, but that nobody finds by looking for that block.
  const NOWHERE = /^(nether_wart|gilded_blackstone|string|book|cobweb|slime_block|honey_block|honeycomb_block|bone_block|hay_block|resin_\w+|sponge|wet_sponge|bell|beacon|conduit|lodestone|enchanting_table|brewing_stand|ender_chest|end_rod|sea_lantern|prismarine_crystals|\w+_(head|skull|shulker_box)|shulker_box)$/;
  // The Nether only with a Gathering that finds the way there, for a bot that may go.
  const reaches = n => native(n) === "overworld" || inNether(n) && !!o.shared().gathering?.netherTrips?.(id);
  const canGet = n => { try { return !!FROM[n] || n === "flint" && !!o.handmade?.sift && canGet("gravel") || (!NOWHERE.test(n) && !o.handmade?.madeOnly?.(bot.registry, n) && reaches(n) && !!o.shared().gathering?.canGather?.(n, bot.registry)); } catch { return false; } };
  const known = new Map(); let went = null;
  function possible(item) {
    const nether = reaches("netherrack"); if (went !== nether) { went = nether; known.clear(); reasons.clear(); }
    if (!known.has(item)) { let ok = false; try { ok = canGet(item) || o.handmade.raw(bot.registry, [{ item, count: 1 }]).every(r => !r.cannot && canGet(r.item)); } catch {} known.set(item, ok); }
    return known.get(item);
  }
  // Why not, for the page: { why, parts: what it lacks for it }, or null when it can be got.
  const reasons = new Map();
  function whyNot(item) {
    if (possible(item)) return null; if (!reasons.has(item)) reasons.set(item, !o.shared().gathering?.canGather ? { why: "the Gathering plugin isn't running", parts: [] } : explain(item, { can: n => canGet(n) || n === "water_bucket", ways: n => o.handmade?.ways?.(bot.registry, n) || [], native }) || { why: "the bots can't make or find it", parts: [] });
    return reasons.get(item);
  }

  // Everything on a list that changes with what it carries: wood first, then what lies about, then what takes a pickaxe.
  async function gatherAll(list, io, goOn = false, by = Infinity, tried = new Set()) {   // tried: gets the names it went for
    const problems = [], failed = new Set(), rank = n => inNether(n) ? 5 : starts.isStart(n) ? 4 : /_log$/.test(n) ? 0 : FROM[n] ? 1 : /stone|deepslate|coal|raw_|diamond|redstone|lapis|obsidian|andesite|diorite|granite|tuff/.test(n) ? 3 : 2;
    for (let n = 0; n < 24; n++) {
      if (Date.now() > by) break; if (goOn && bot.inventory.emptySlotCount() < 2) await makeRoom(io); if (goOn && bot.inventory.emptySlotCount() < 2) break;   // no room for more: what is there gets made and carried home first
      const todo = list().filter(r => r.count > 0 && !r.cannot && reaches(r.item) && !failed.has(r.item)).sort((a, b) => rank(a.item) - rank(b.item)); if (!todo.length) break;
      let { item, count } = todo[0]; tried.add(item);
      try {
        if (!inNether(item)) await backOver(io);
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
  // Raw meat is worth a third of cooked meat, and Auto eat only eats it raw when the bot starves. So it cooks what it
  // needs for itself where it is, as long as the base has no furnaces (o.cooksAtBase). The rest it takes home raw.
  // Without the fuel or stones close by it goes on with raw meat: that is no reason to stay out for long.
  const cookedPoints = () => bot.inventory.items().reduce((n, i) => n + (o.handmade?.COOKED?.[i.name] || /rotten|spider_eye|poison|puffer|suspicious|chorus/.test(i.name) ? 0 : (bot.registry.foodsByName?.[i.name]?.foodPoints || 0) * i.count), 0);
  // Auto eat leaves the raw meat alone meanwhile, unless the bot gets really hungry.
  async function cookMeat(io, minutes = 8) { const before = bot.torikCooking; bot.torikCooking = true; try { return await cookMeat_(io, minutes); } finally { bot.torikCooking = before; } }
  async function cookMeat_(io, minutes) {
    const C = o.handmade?.COOKED; if (!C || o.cooksAtBase?.() || byBuild() || !o.handmade.canDig(bot, "cobblestone")) return 0;
    const by = Date.now() + minutes * 60000, failed = new Set(); let made = 0;
    while (cookedPoints() < FOOD_FULL && Date.now() < by) {
      const [meat, n] = [...all()].filter(([k, n]) => Object.hasOwn(C, k) && n >= 3 && !failed.has(k)).sort((a, b) => b[1] - a[1])[0] || []; if (!meat) break;
      const count = Math.min(n, 16), lack = () => o.handmade.raw(bot.registry, [{ item: C[meat], count: have(C[meat]) + count }], all());
      try { await gatherAll(lack, io, true, by); if (lack().length) break; made += await make(C[meat], count, io) || 0; } catch (e) { io.check(); if (e.cancelled || e.hold) throw e; log("info", `cooking ${words(meat)}: ${e.message}`); failed.add(meat); }
    }
    if (made) log("info", `cooked ${made} meat for itself`); return made;
  }
  // Out there with a /rtp that takes it somewhere new, and a way back from anywhere.
  const canJump = () => { const r = settings().rtpCommand; return o.canReturn() && !!r && !T.missing(bot, r) && travel.worldOf(bot) === "overworld" && !byBuild(); };
  async function fill(io) { where.eating = true; try { await fill_(io); await cookMeat(io); } finally { where.eating = false; } }
  async function fill_(io) {
    await eatUp(io); if (!(points() < FOOD_LOW || bar() < 12)) return more(io);
    // No animals here: another place, and once more. A bot that has next to nothing doesn't give up after the second or third.
    for (let i = 0; i < (low() ? 8 : 3) && points() < FOOD_LOW; i++) {
      try { if (i) { if (where.landed || canJump()) await goOut("overworld", io); else await wander(io, 130, "looking for animals somewhere else"); } await hunt(io); } catch (e) { io.check(); if (e.cancelled || e.hold) throw e; log("info", `hunting: ${e.message}`); if (e.stayed) break; }
      await eatUp(io);
    }
    if (!points() && bar() < 8) log("warn", "found nothing to eat"); else await more(io);
  }
  // Some for the others too while the crew's storage is short of it: the farms don't feed anybody yet. Only animals it sees
  // from here: a walk to look for some, on every trip of every bot, would take longer than hunting when somebody is hungry.
  async function more(io) {
    const n = where.gear ? 0 : o.crewFood?.() || 0; if (!n || low() || bot.inventory.emptySlotCount() < 6) return;
    try { await hunt(io, 3 * 60000, null, Math.max(points(), FOOD_FULL) + n, false); } catch (e) { io.check(); if (e.cancelled || e.hold) throw e; log("info", `hunting for the others: ${e.message}`); }
  }
  // Its own gear comes before the build: up to a full set of diamond tools and armor (kit.js). Whatever
  // it has made when the time is up is worn and used. Gives back what is still missing.
  // earn(io): as in trip.
  async function kitUp(io, minutes = 60, { earn = null } = {}) {
    io = watched(io); where.out = null; where.gear = true;
    let by = Date.now() + minutes * 60000; const step = async (what, fn) => { try { return await fn(); } catch (e) { io.check(); if (e.cancelled || e.hold || e.full) throw e; log("info", `${what}: ${e.message}`); return null; } };
    if (!o.handmade) throw new Error("this version can't craft by itself yet");
    await step("putting armor on", () => kit.wear(bot)); if (!kit.missing(bot).length) return [];
    const rich = () => have("diamond") >= kit.cost(kit.missing(bot));   // it has them all already, from the shop or the crew's chests: then no iron comes first
    // The pickaxe first, it makes the rest quicker. Then what keeps it alive. Diamonds become a piece as
    // soon as there are enough for one: what it wears is safer than what it carries.
    const failed = new Set(), KIT = [/pickaxe/, /helmet|chestplate|leggings|boots/, /sword|_axe|shovel|hoe/];
    const spend = async group => {
      const want = () => kit.missing(bot).filter(n => group.test(n) && !failed.has(n));
      for (let n; (n = want().find(x => have("diamond") >= kit.cost([x])));) { await step(words(n), () => make(n, 1, io)); if (kit.missing(bot).includes(n)) failed.add(n); await step("putting armor on", () => kit.wear(bot, { drop: true, plain: o.plain })); }
      return want();
    };
    where.eating = starving(); try { await goOut("overworld", io); } finally { where.eating = false; } if (low()) await fill(io); if (!rich()) { await basics(io); await sword(io); } for (const group of KIT) if ((await spend(group)).length) break;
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
  // Something to fight and hunt with, as soon as it has a pickaxe: that takes a minute.
  async function sword(io) {
    if (!o.handmade?.make || bot.inventory.items().some(i => /_(sword|axe)$/.test(i.name))) return; const g = [{ item: "stone_sword", count: 1 }];
    try { await gatherAll(() => o.handmade.raw(bot.registry, g, all()), io, true, Date.now() + 4 * 60000); if (!o.handmade.raw(bot.registry, g, all()).length) await make("stone_sword", 1, io); } catch (e) { io.check(); if (e.cancelled || e.hold) throw e; log("info", `stone sword: ${e.message}`); }
  }
  // Goes out for the build without its diamond gear (that didn't work out for now): never with nothing on at all.
  async function outfit(io, minutes = 20) {
    if (!o.handmade?.make) return; const by = Date.now() + minutes * 60000, step = async (what, fn) => { try { return await fn(); } catch (e) { io.check(); if (e.cancelled || e.hold) throw e; log("info", `${what}: ${e.message}`); } };
    await step("putting armor on", () => kit.wear(bot)); const goal = kit.bare(bot).map(k => ({ item: `iron_${k}`, count: 1 })); if (!goal.length) return;
    for (const g of goal) { if (Date.now() > by) break; await step(words(g.item), async () => { const p = await gatherAll(() => o.handmade.raw(bot.registry, [g], all()), io, true, by); if (o.handmade.raw(bot.registry, [g], all()).length) throw new Error(p[0] || "too little for it"); await make(g.item, 1, io); }); }
    await step("putting armor on", () => kit.wear(bot));
  }
  // One trip for a part of what the build needs: [{ item, count }]. Everything it managed to get counts.
  // earn(io): once it has its tools and something to eat, to get money for the shop first (shop.js).
  async function trip(list, tools = [], { earn = null, home = false } = {}) {   // home: only the raw things for it, made at the base
    const io = watched(o.io()); where.out = null; where.nether = where.far = false; where.gear = false; where.places = 0; where.mixed = list.some(x => !x.filler && !starts.isStart(x.item)); making().set(id, new Map(list.filter(x => !x.filler).map(x => [x.item, x.count]))); let made = 0;
    try {
      if (!o.handmade) throw new Error("this version can't craft by itself yet");
      // Starving out there already: it looks for food right here first, and only then somewhere else.
      if (starving() && travel.worldOf(bot) === "overworld" && !byBuild()) { where.out = "overworld"; where.landed = !!(o.canReturn() && settings().rtpCommand && !T.missing(bot, settings().rtpCommand)); }
      else { where.eating = starving(); try { const t0 = Date.now(); await goOut("overworld", io); o.pace?.note("$trip", (Date.now() - t0) / 1000 + 60, 16); } finally { where.eating = false; } }   // about a minute for the tools and the way back
      if (low()) await fill(io);
      await basics(io); if (settings().gear && list.length) await sword(io); await fill(io); if (settings().gear && list.length) await outfit(io); if (where.landed) await glean(io, list.map(x => x.item));
      if (earn) await earn(io);
      // What it carries for the build already isn't used up for something else.
      const goal = new Map(); for (const n of o.needs?.() || []) if (have(n)) goal.set(n, Math.min(have(n), o.needCount?.(n) ?? Infinity));   // no more than the build needs: a bot with ten stacks of cobblestone went out for twelve more
      for (const x of [...tools.map(t => ({ item: `stone_${t}`, count: 1 })), ...list]) goal.set(x.item, (goal.get(x.item) || have(x.item)) + x.count);
      const lack = () => [...goal].map(([item, n]) => ({ item, count: n - have(item) })).filter(x => x.count > 0);
      // Raw things it had with it from before can go to make room, so those are not gathered again.
      const problems = [], asked = new Set(list.map(x => x.item)), now = () => [...goal].map(([item, n]) => ({ item, count: o.handmade.isRaw?.(item) && !asked.has(item) ? Math.min(n, have(item)) : n }));
      where.trip = bag.useful(bot.registry, [...list, ...tools.map(t => ({ item: `stone_${t}`, count: 1 }))], o.handmade.plan);
      // So long, and then it goes home with what it has. One was out for deepslate for over 40 minutes, with 32 pieces to show for it,
      // while the walls waited. What it didn't get round to by then isn't hard to get, that is for the next trip.
      const tried = new Set(), kinds = () => o.handmade.raw(bot.registry, now(), all(), { home }), far = kinds().some(r => inNether(r.item) && reaches(r.item)), by = Date.now() + (far ? LIMITS.nether : LIMITS.trip); if (far) { where.far = true; for (const n of PORTAL) where.trip.add(n); }
      problems.push(...await gatherAll(kinds, io, true, by, tried)); if (!(home && o.canReturn())) await backOver(io); const late = Date.now() >= by; if (late) log("info", "has been out long enough, so it goes on with what it got");
      const untried = x => late && !kinds().some(r => tried.has(r.item) && o.handmade.raw(bot.registry, [{ item: x.item, count: 1 }], new Map(), { home }).some(q => q.item === r.item));
      if (home) {
        for (const x of tools) if (!bot.inventory.items().some(i => i.name.endsWith(`_${x}`))) try { made += await make(`stone_${x}`, 1, io) || 0; } catch (e) { io.check(); problems.push(`${words(x)}: ${e.message}`); }
        for (const p of new Set(problems)) log("warn", p); const l = [...list].map(x => ({ item: x.item, count: x.count })), ok = x => o.handmade.isRaw?.(x.item) ? have(x.item) > 0 : [x.count, Math.ceil(x.count / 4), 1].some(n => !o.handmade.raw(bot.registry, [{ item: x.item, count: n }], all(), { home }).some(r => r.item !== "coal"));
        const short = l.filter(x => !ok(x)).map(x => ({ ...x, untried: untried(x) })); return { made: made + l.length - short.length, short, problems, home: true };
      }
      // With too little for all of it, it makes as many as it can, and doesn't start looking for the rest once more.
      const enough = x => { for (let n = x.count; n > 0; n = n > 8 ? Math.floor(n * 0.8) : n - 1) if (!o.handmade.raw(bot.registry, [{ item: x.item, count: n }], all()).length) return n; return 0; };
      for (const x of lack()) { if (o.handmade.isRaw?.(x.item)) continue; const n = enough(x) || (Date.now() >= by ? 0 : x.count); if (n) try { made += await make(x.item, n, io, by) || 0; } catch (e) { io.check(); problems.push(`${words(x.item)}: ${e.message}`); } }
      for (const p of new Set(problems)) log("warn", p); return { made, short: lack().map(x => ({ ...x, untried: untried(x) })), problems };
    } finally { making().delete(id); where.trip = null; }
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
  return { trip, kitUp, outfit, sword, fill, cookMeat, ashore, starving, roomToEat, gatherFor, makeable, possible, whyNot, hunt, goOut, get, wander, points, weakAtNight, landed: () => where.landed, junk: want => bag.junk(bot, { keep: useful(), want, plain: o.plain, need: needCount }), told: gone => bag.told(gone, { need: needCount, keep: useful() }) };
}
module.exports = { createAlone, LIMITS };
