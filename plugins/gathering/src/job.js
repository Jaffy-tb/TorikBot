// One bot at work: a loop that looks at the situation, does the most pressing thing for a
// while, and looks again. Interruptions (danger, a fight, a stop) unwind to the loop.
//
// A job is either the bot's own (no `batch`) or a batch of item requests from other plugins.
const { Vec3 } = require("vec3");
const { sleep, Interrupt, JobOver, keyOf, showPos, between, ask, pretty } = require("./util");
const catalog = require("./catalog");
const pack = require("./pack");
const { createRun } = require("./run");
const { createTerrain, HEADINGS } = require("./terrain");
const { createTools } = require("./tools");
const { createDigger } = require("./digger");
const { createLegs, createFoes } = require("./legs");
const { createScout } = require("./scout");
const { createBurrow } = require("./burrow");
const { createGuard } = require("./guard");
const { createEscape } = require("./escape");
const { createTrips } = require("./trips");
const { createLoot } = require("./loot");
const { createBase } = require("./base");
const { heldByOther } = require("./hold");
const { LAVA } = require("./cells");

const MINUTE = 60000;
const RETRY_MINUTES = [10, 20, 40, 60];

// env: { bot, id, cfg, db, store, chestList, others, lib, speed, goals, Movements, turnstile, combining,
//        memory, batch, carried, say, log, relogin, onFinished(reason), onDelivered(goal) }
function createJob(env) {
  const { bot, id, cfg, store, others, lib, speed, goals, turnstile, memory, batch, carried } = env;
  const say = env.say, log = env.log;
  const state = {
    status: "starting", detail: "", phase: "work", gathered: {}, total: 0, mined: 0, homeTrips: 0, emergencies: 0, escapes: 0,
    tossed: 0, ghosts: 0, danger: null, since: Date.now(), blocks: [], lastSpot: null
  };
  const setStatus = (status, detail = "") => { state.status = status; state.detail = detail; };
  const run = createRun({ onInterrupt: () => legs?.halt() });
  let legs, scout, target, goal = null;
  let trip = null, atWork = false, startSpot = null, lastSpot = null;
  let toolsChecked = false, lastToss = 0, lastTossNote = 0, treeSince = 0, oceanAt = 0, keptFullTold = false, nearTold = false;
  let lastYield = Date.now(), noneSince = 0, heading = Math.floor(Math.random() * 4), searching = false, resting = false, levelFailures = 0;
  let place = { at: Date.now(), trouble: 0 }, badPlaces = 0;
  let finished = false, burst = 0, burstNote = 0, bonusAt = null, bonus = [];
  const failures = new Map(), trees = new Map();

  const undoDigTime = ask(() => lib.enchants?.fix(bot), null);
  const terrain = createTerrain(bot);
  const foes = createFoes(bot, () => {
    const kinds = ["spawner", "trial_spawner"].map(n => bot.registry.blocksByName[n]?.id).filter(x => x !== undefined);
    return lib.finder ? lib.finder.findBlocks(bot, { matching: kinds, point: bot.entity.position, maxDistance: 40, count: 8, budgetMs: 20 }) : [];
  });
  const tools = createTools({ bot, enchants: lib.enchants });
  const handling = pack.createHandling({ bot, speed, say });

  // ---- What counts as wanted, and what must not be thrown away ----
  let rulesCache = null;
  function rules() {
    if (rulesCache) return rulesCache;
    const reg = bot.registry, words = new Set([...(cfg.protect || [])]);
    if (batch) for (const r of env.ownResources) words.add(r);
    const secured = new Set(words.size ? catalog.resolve(reg, [...words]).items : []);
    for (const n of carried) secured.add(n);
    const own = target || catalog.resolve(reg, cfg.resources);   // items can arrive before the first look around
    const wanted = new Set(batch ? batch.goals.map(g => g.item) : own.items);
    return rulesCache = { cfg, wanted, secured, deliver: new Set(batch ? batch.goals.map(g => g.item) : carried), room: env.stockRoom };
  }
  const isWanted = n => rules().wanted.has(n) || rules().secured.has(n);

  // What the bot picks up next: what the block it goes for turns into (without a name: the nearest
  // one), else anything it was asked to gather.
  const nextBlock = () => { const p = scout?.candidates(1, worthMining)[0]; return p && terrain.at(p)?.name; };
  function coming(block = nextBlock()) {
    const wanted = rules().wanted, b = block && bot.registry.blocksByName[block];
    const names = b ? catalog.dropsOf(bot.registry, block, tools.level(tools.forBlock(b).item, "silk_touch") > 0).filter(n => wanted.has(n)) : [];
    return names.length ? new Set(names) : wanted;
  }
  const isFull = block => pack.freeSlots(bot) === 0 && pack.isFull(bot, coming(block));

  function onPickup(name, count) {
    gainedAt = Date.now();
    if (!rules().wanted.has(name)) return;
    state.gathered[name] = (state.gathered[name] || 0) + count; state.total += count; lastYield = Date.now(); activity = Date.now();
    if (!batch) return;
    for (const g of batch.goals) if (g.item === name) g.got += count;
  }
  let activity = 0, gainedAt = Date.now();
  const loot = createLoot({ bot, run, cfg, goals, legs: { walk: (...a) => legs.walk(...a), push: (...a) => legs.push(...a) }, tunnel: (...a) => burrow.go(...a), safe: p => !cfg.avoidDanger || !(lavaBy(p) || terrain.fireBy(p.floored())), isWanted, onPickup });

  // Lava in, next to or right under a place: a drop there is lost, and not worth stepping up to.
  const lavaBy = p => { const c = p.floored(); return [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0], [0, -2, 0]].some(([x, y, z]) => terrain.look(c.x + x, c.y + y, c.z + z) & LAVA); };

  const base = createBase({ ...env, run, legs: { walk: (...a) => legs.walk(...a) }, tools, handling, rules, setStatus,
    holdBack: () => mayToss() && !!lastSpot && !state.finishing && !trip?.waiters.length && !base.nearHome(lastSpot) });
  const mayEdit = () => !base.nearHome();
  legs = createLegs({ ...env, run, terrain, foes, noEdits: p => base.nearHome(p) });
  const digger = createDigger({ bot, run, cfg, speed, tools, handling, terrain, guarded: legs.guarded, stats: state, say, log });
  const burrow = createBurrow({ bot, run, legs, digger, terrain, goals, log, pileCost: c => loot.pileCost(c),
    // Only when nothing will want to walk back up: home is a command away and the way to work doesn't lead back here.
    mayDrop: () => cfg.homeMethod === "command" && !!cfg.homeCommand && (batch || cfg.afterHome !== "last") });
  const trips = createTrips({ bot, run, cfg, legs, teleport: lib.teleport, base, say, memory, lavaNear: () => escape.lavaNear() });
  const escape = createEscape({ bot, run, cfg, goals, legs, digger, terrain, foes, trips, memory, say });
  const guard = createGuard({
    bot, id, cfg, terrain, foes, others, signal: (kind, why) => { if (kind === "danger") state.danger = why; run.signal(kind, why); }, progress: () => activity,
    situation: () => ({ atWork: state.phase === "work" && run.mode === "work", judged: state.phase === "work" && run.mode === "work" && !resting && !!target, searching, fighting: state.status === "fighting" })
  });

  // ---- Targets ----
  function aimAt(words) {
    target = catalog.resolve(bot.registry, words);
    rulesCache = null;
    if (!target.blocks.length) throw new JobOver(target.unknown.join("; ") || "nothing to gather");
    scout?.stop();
    scout = createScout({ bot, cfg, target, finder: lib.finder, turnstile, terrain, log });
    state.blocks = target.blocks; failures.clear(); trees.clear(); noneSince = 0; levelFailures = 0;
  }
  function nextGoal() {
    const open = batch.goals.find(g => g.got < g.count) || null;
    if (open === goal) return;
    goal = open;
    if (!open) return;
    say(`gathering ${open.count} ${pretty(open.item)}`, "info");
    aimAt([open.item]); toolsChecked = false;
  }
  const isTree = b => {
    const k = keyOf(b.position);
    if (!trees.has(k)) { if (trees.size > 2000) trees.clear(); trees.set(k, terrain.partOfTree(b)); }
    return trees.get(k);
  };
  let toolLess = null;     // a block no carried tool can harvest
  // Not back to where a creeper stands: that ends in running from it again and again. One that
  // is here already doesn't count: running from it is the guard's job, and staying is no better.
  let creepers = [], creepersAt = 0;
  function byCreeper(p) {
    if (!cfg.avoidDanger) return false;
    if (Date.now() - creepersAt > 250) { creepersAt = Date.now(); creepers = foes.within(48).filter(f => f.name === "creeper" && between(f.position, bot.entity.position) > 8).map(f => f.position.clone()); }
    return creepers.some(c => between(c, p) < 8);
  }
  function worthMining(b) {
    if (byCreeper(b.position)) return false;
    if (!terrain.mineable(b) || legs.guarded(b.position)) return false;
    if (cfg.mineMode === "legit" && !terrain.exposed(b.position)) return false;
    if (catalog.isLog(b.name) && !isTree(b)) return false;
    if (b.harvestTools && !tools.forBlock(b).ok) { toolLess = b; return false; }
    return true;
  }
  const inSight = b => ask(() => bot.canSeeBlock(b), false) || b.boundingBox === "empty";

  // ---- Trips home ----
  function askTrip(reason, { waiter, soon = true, flee = false } = {}) {
    if (!trip) trip = { reason, waiters: [], tries: 0, notBefore: 0, flee };
    if (waiter) { if (trip.unloaded) waiter(trip.result); else trip.waiters.push(waiter); }   // too late to wait for the unloading: say how it went
    if (soon) trip.notBefore = Math.min(trip.notBefore, Date.now());
    return trip;
  }
  const answer = (t, result) => { for (const w of t.waiters.splice(0)) w(result); };
  const homeSet = () => !!cfg.homePosition || (cfg.homeMethod === "command" && !!cfg.homeCommand);
  const trouble = () => { if (!memory.unload) memory.unload = { tries: 0, logins: 0, later: 0, full: 0 }; return memory.unload; };

  async function goHome() {
    const t = trip, noted = Date.now() - (memory.tripEnded || 0);
    if (noted < 10000) await run.pause(10000 - noted);
    if (!homeSet()) {
      say(`it should go home (${t.reason}), but it has no home yet. Set one on the Gathering page`, "alert");
      answer(t, { ok: false, message: "this bot has no home yet" });
      trip = null; await rest(MINUTE); return false;
    }
    state.phase = "home"; atWork = false; base.landed = null;
    try {
      return await run.during("home", async () => {
        if (!t.flee && mayToss() && !base.nearHome() && lastSpot) await tossJunk();
        setStatus("going home", t.reason);
        say(`going home: ${t.reason}`, "info");
        if (!(await trips.home()) && !(await waitUntilHome())) {
          t.tries++; t.notBefore = Date.now() + 30000;
          answer(t, { ok: false, message: "couldn't get home" });
          return false;
        }
        if (t.unloaded) { await restock(); trip = null; memory.tripEnded = Date.now(); return true; }
        setStatus("at home", "unloading");
        const before = checkGoals(); let u;
        // Counted even when a fight breaks the unloading off halfway.
        try { u = await base.unload(); } finally { deliver(before); }
        if (u.failed && u.problem && !u.nothing) { if (!(await unloadFailed(t, u))) return false; }
        else memory.unload = null;
        if (u.stored) { say(`put ${u.stored} items away${u.left ? `, ${u.left} didn't fit` : ""}`, "info"); state.homeTrips++; }
        else if (u.nothing) { log("info", u.problem); state.homeTrips++; }
        const emptied = !u.left;
        if (emptied) { store.clearSwitch(id); if (cfg.protect || cfg.dumpBeforeSwitch) { delete cfg.protect; delete cfg.dumpBeforeSwitch; } carried.clear(); rulesCache = null; }
        t.unloaded = true;
        t.result = { ok: !u.failed || !!u.nothing, message: u.stored ? `put ${u.stored} items away` : u.problem || "nothing went in", left: u.left };
        answer(t, t.result);
        await restock();
        trip = null; memory.tripEnded = Date.now();
        return true;
      });
    } finally { state.phase = "work"; if (trip) memory.tripEnded = Date.now(); }
  }
  // Not home, or not yet: a late teleport or a player may still bring the bot there.
  async function waitUntilHome() {
    const spot = cfg.homePosition || store.landing(id);
    say(`not home yet: it ended up at ${showPos(bot.entity.position)}${spot ? ` and home is ${Math.round(between(spot, bot.entity.position))} blocks away` : ""}. Does ${cfg.homeCommand || "the way to the home spot"} work for this bot?`, "alert");
    const end = Date.now() + 2 * MINUTE;
    while (Date.now() < end) { if (base.isHome() === true) return true; await run.pause(2000); }
    return false;
  }
  // The haul didn't go in. True: carry on with the trip and work with the haul for now.
  async function unloadFailed(t, u) {
    const m = trouble(), free = pack.freeSlots(bot);
    const again = ms => { t.notBefore = Date.now() + ms; return false; };
    const relogin = () => { m.logins++; say(`nothing went into the chest (${u.problem}); logging in again`, "alert"); env.relogin("the dump chest can't be used"); return again(5000); };
    if (free > 0) {
      const gaps = cfg.unloadGapsMs || [30000, 60000];
      if (m.tries < gaps.length) { say(`nothing went into the chest: ${u.problem}. Trying again in ${Math.round(gaps[m.tries] / 1000)} s`, m.tries ? "info" : "alert"); return again(gaps[m.tries++]); }
      if (u.unusable && m.logins < 2) return relogin();
      const minutes = RETRY_MINUTES[Math.min(m.later++, RETRY_MINUTES.length - 1)];
      m.notBefore = Date.now() + minutes * MINUTE;
      say(`still can't unload (${u.problem}); working on with the haul, next try in ${minutes} minutes or when full`, "alert");
      if (batch) return again(minutes * MINUTE);
      return true;
    }
    m.full++;
    if (m.full > (cfg.fullRetries ?? 5)) { memory.unload = null; answer(t, { ok: false, message: u.problem, left: u.left }); throw new JobOver(`the inventory is full and can't be unloaded: ${u.problem}. It carries ${pack.describe(bot)}`); }
    if (u.unusable && m.full % 2 === 0) { if (m.logins < 2) return relogin(); say(`the dump chest can't be used (${u.problem}); trying again in 10 minutes`, "alert"); return again(10 * MINUTE); }
    say(`full, and nothing went into the chest: ${u.problem}. Trying again in a minute`, "alert");
    return again(MINUTE);
  }
  // A request is only done once its items are in the chest. What was picked up but is no longer
  // there (a death on the way) has to be gathered again.
  const holding = item => pack.countOf(bot, i => i.name === item);
  function checkGoals() {
    const before = new Map();
    if (batch) for (const g of batch.goals) { const have = holding(g.item); before.set(g, have); if (!g.done) g.got = Math.min(g.got, (g.brought || 0) + have); }
    return before;
  }
  function deliver(before) {
    for (const [g, had] of before) {
      g.brought = (g.brought || 0) + Math.max(0, had - holding(g.item));
      if (!g.done && g.got >= g.count && g.brought >= g.count) { g.done = true; env.onDelivered(g); }
    }
  }
  // It got the tool at home: when that one breaks too, a trip is worth it again.
  function equipped() { for (const [name, a] of memory.toolFor || []) if (tools.forBlock(a.block).ok) memory.toolFor.delete(name); }
  async function restock() {
    setStatus("at home", "taking along what the job needs");
    await base.armour();
    const lacking = await base.restockTools(target);
    toolsChecked = true;
    equipped();
    await base.food();
    if ((bot.health ?? 20) < cfg.healthyAt) {
      setStatus("at home", "healing");
      if (!(await base.recover(cfg.healSeconds))) say("didn't heal fully in time; going back to work", "alert");
    }
    if (typeof base.combineState() !== "string" || pack.stacks(bot).some(i => i.name === "enchanted_book" && !tools.level(i, "vanishing_curse"))) await base.combineBooks();
    if (!lacking.length || tools.canWork(target)) return;
    const kind = lacking[0].kind;
    if (batch) throw new JobOver(`there is no ${kind} at home for ${pretty(goal?.item)}`);
    // Without a tool there is no point in leaving: watch the inventory, and look in the chests every 5 minutes.
    while (!tools.canWork(target)) {
      say(`there is no ${kind} at home for this job; put one in a chest or give it to the bot`, "alert");
      setStatus("waiting", `for a ${kind}`);
      for (let i = 0; i < 300 && !tools.canWork(target); i++) await run.pause(1000);
      if (!tools.canWork(target)) await base.restockTools(target);
    }
    equipped();
  }

  // ---- Unwanted items ----
  let justOut = false;
  async function toss(items, makeRoom = true) {
    // Deep in rock there is often no side open far enough: make one, or it would all go home.
    // Never to where it goes next: it would walk over the pile and pick everything up again.
    if (makeRoom && loot.onPile()) await wander(8);
    const next = scout?.candidates(1, worthMining)[0] || null, side = pack.openSide(bot, next);
    if (makeRoom && cfg.mineMode !== "legit" && !base.nearHome() && side && (side.room < 3 || side.inTheWay)) { try { await burrow.niche(next); } catch (e) { run.rethrow(e); } }
    const r = await handling.toss(items, run.check, loot.pickups, next);
    if (r.gone) { state.tossed += r.gone; loot.threw(r.side); }
    if (r.why && Date.now() - lastTossNote > MINUTE) { lastTossNote = Date.now(); log("info", `unwanted items: ${r.why}`); }
    return r.gone;
  }
  const mayToss = () => cfg.dropUnwanted !== "off" && cfg.dropJunkBeforeHome !== false;
  const ofClass = kind => { const classes = pack.sortOut(bot, rules()); return pack.stacks(bot).filter(i => classes.get(i.slot) === kind); };
  // Throws all junk away, a second time if some of it stayed. True when anything went.
  async function tossJunk() {
    let gone = 0;
    for (let i = 0; i < 2; i++) {
      const junk = ofClass("junk"); if (!junk.length) break;
      try { const n = await toss(junk); gone += n; if (!n) break; } catch (e) { run.rethrow(e); break; }
    }
    return gone > 0;
  }
  async function dropJunk(must = false) {
    const how = batch ? "always" : cfg.dropUnwanted;
    if (how === "off" || !lastSpot || base.nearHome()) return false;
    const free = pack.freeSlots(bot), since = Date.now() - lastToss;
    const due = must || (how === "always" ? free <= 3 && since > 3000 || since > 15000 : free <= 1 && since > 5000);
    if (!due) return false;
    lastToss = Date.now();
    const junk = ofClass("junk");
    // Stone that storage could still use never costs a trip of its own: nine stacks at most stay when room runs out.
    if (free <= 1 && junk.length < 6) junk.push(...ofClass("filler").sort((a, b) => b.count - a.count).slice(9));
    // A few pieces aren't worth stopping for, and beside an old pile they would only be swapped for that.
    if (!junk.length || (!must && how !== "always" && (junk.length < 5 || loot.onPile()))) return false;
    setStatus("working", "dropping unwanted items");
    const gone = await toss(junk, must || free <= 3);   // with room to spare it can wait for an open spot
    if (gone) await handling.reserveSlots(pack.sortOut(bot, rules()), rules().wanted, run.check, coming());
    return gone > 0;
  }

  // ---- Getting to the work place ----
  async function rest(ms) { resting = true; try { await run.pause(ms); } finally { resting = false; } }
  async function goToWork() {
    setStatus("travelling", cfg.where === "rtp" ? cfg.rtpCommand : "to the work place");
    const back = !batch && cfg.afterHome === "last" && lastSpot;
    try {
      if (back) await trips.toSpot(lastSpot.floored(), 2);
      else if (cfg.where === "rtp") { resting = true; try { if (!(await trips.toWorkByTeleport(() => !!batch && Date.now() > batch.deadline))) return; } finally { resting = false; } lastYield = Date.now(); noneSince = 0; arrived(); }
      else if (cfg.where === "location") await trips.toSpot(cfg.location, 2);
      else if (between(startSpot, bot.entity.position) > 3) await trips.toSpot(startSpot.floored(), 1);
    } catch (e) {
      run.rethrow(e);
      say(`couldn't get to the work place: ${e.message}. Trying again in 30 s`, "alert");
      await rest(30000); return;
    }
    atWork = justOut = true; lastSpot = bot.entity.position.clone(); scout.reset(); failures.clear(); levelFailures = 0;
  }
  async function leaveOcean() {
    for (let i = 0; i < 10; i++) {
      setStatus("travelling", "leaving the ocean");
      if (escape.inLiquid()) await escape.toLand();
      if (await trips.random()) { atWork = !escape.lavaNear(); scout.reset(); lastYield = Date.now(); arrived(); if (terrain.waterShare() < 0.6) return; continue; }
      await rest(30000);
    }
  }

  // ---- Mining ----
  async function mineAt(p) {
    const b = terrain.at(p), r = await digger.breakAt(p);
    if (r === "mined") { rooted = rootedPlaces = 0; place.trouble = 0; place.at = Date.now(); badPlaces = 0; activity = lastYield = Date.now(); noneSince = 0; lastSpot = bot.entity.position.clone(); loot.dug(p); failures.delete(keyOf(p)); scout.forget(p); return true; }
    if (r === "gone") { scout.forget(p); return true; }
    if (r === "notool") toolLess = b;
    return false;
  }
  // With random teleports there is no reason to hang on in a poor place, such as a swamp or a
  // shore: trouble without mining anything in between adds up, and then it moves on. After one
  // bad place it is a little more patient with the next, so it doesn't teleport all the time.
  // Down at an ore's level a new place costs minutes of digging, so there it takes a lot more.
  const troubled = () => { place.trouble++; };
  const placeIsBad = () => cfg.where === "rtp" && place.trouble >= (target.band ? 12 : 4) && Date.now() - place.at > Math.min(300, (target.band ? 180 : 60) * Math.pow(1.5, badPlaces)) * 1000;
  function arrived() { place = { at: Date.now(), trouble: 0 }; }
  function failed(p, why) {
    troubled();
    const k = keyOf(p), n = (failures.get(k) || 0) + 1, name = terrain.at(p)?.name || "a block";
    failures.set(k, n);
    if (n < (cfg.mineMode === "legit" ? 1 : 3)) return;
    scout.giveUp(p); failures.delete(k);
    // What can't be reached on a tree, can't be reached higher up on it either.
    if (catalog.isLog(name) && p.y > bot.entity.position.y) for (let up = p.offset(0, 1, 0); catalog.isLog(terrain.at(up)?.name || ""); up = up.offset(0, 1, 0)) scout.giveUp(up); log("info", `giving up on ${name}: ${why}`);
  }
  // Go to a block and mine it, whichever way suits it.
  async function pursue(p) {
    const b = terrain.at(p), name = b ? b.name : target.blocks[0], reachable = () => { const now = terrain.at(p); return !!now && digger.inReach(p) && (inSight(now) || touching(p)); };
    setStatus("working", `going for ${pretty(name)}`);
    const onFoot = cfg.mineMode === "legit" || catalog.PLANT.test(name) || catalog.isLog(name) || (b && terrain.exposed(p) && between(p, bot.entity.position) < 40);
    const tunnel = cfg.mineMode === "xray" && !catalog.PLANT.test(name) && !catalog.isLog(name) && mayEdit();
    let why = "no way to it";
    // Digging there takes no route planning, so where that's possible one short look for a
    // walk is enough, and none once that failed for this block.
    const kinds = tunnel ? (failures.has(keyOf(p)) ? [] : ["plain"]) : mayEdit() ? ["plain", "work"] : ["plain"];
    if (onFoot) {
      const reach = Object.assign(new goals.GoalNear(p.x, p.y, p.z, 1), {
        isEnd: n => Math.hypot(n.x + 0.5 - p.x - 0.5, n.y + 1.62 - p.y - 0.5, n.z - p.z) <= digger.REACH - 0.4 && (terrain.at(new Vec3(n.x, n.y, n.z))?.boundingBox !== "block")
      });
      for (const kind of kinds) {
        try { await legs.walk(reach, { kind, ms: legs.timeFor(p), think: tunnel ? 600 : kind === "plain" ? 1500 : 3000 }); } catch (e) { run.rethrow(e); why = e.message; continue; }
        if (!reachable()) { try { await legs.walk(new goals.GoalGetToBlock(p.x, p.y, p.z), { kind, ms: 20000, think: 1000 }); } catch (e) { run.rethrow(e); why = e.message; } }
        if (reachable() && await mineAt(p)) return true;
      }
    }
    if (!mayEdit() && !nearTold && cfg.mineMode === "xray") { nearTold = true; say("this close to home it only takes what it can walk to; it doesn't dig or build its way there", "info"); }
    if (!tunnel) {
      // Not one way out for the planner, not even by digging: say what the bot stands in.
      if (/^No path/.test(why) && Date.now() - boxedNote > 5 * MINUTE) { boxedNote = Date.now(); log("info", `no way at all to ${pretty(name)}, ${p.y - burrow.footing().y} up: ${burrow.surroundings()}`); }
      failed(p, why); return false;
    }
    const flat = Math.hypot(p.x - bot.entity.position.x, p.z - bot.entity.position.z);
    // A long way over open ground is quicker on foot; dig from there.
    if (flat > 24 && bot.entity.position.y > p.y) { try { await legs.walk(new goals.GoalNearXZ(p.x, p.z, 8), { ms: legs.timeFor(p), think: 2000 }); } catch (e) { run.rethrow(e); } }
    let result; const began = bot.entity.position.clone();
    try { result = await burrow.toBlock(p, reachable, { onStep: () => { return !target.ids.has(terrain.at(p)?.type ?? -1) && !!terrain.at(p) || isFull(name); }, maxSteps: 30 + 3 * Math.ceil(flat + Math.abs(p.y - bot.entity.position.y)) }); }
    catch (e) { if (!e.needsTool) throw e; if (tools.missing(target).length) toolLess = e.needsTool; else { failed(p, e.message); await wander(12); } return false; }
    if (result === "stopped") return true;
    // Across a gap, say: a planned route can bridge it.
    if (result === "blocked" && onFoot && !failures.has(keyOf(p)) && !escape.inLiquid()) {
      try { await legs.walk(new goals.GoalGetToBlock(p.x, p.y, p.z), { kind: "work", ms: legs.timeFor(p), think: 2000 }); if (reachable()) result = "done"; } catch (e) { run.rethrow(e); }
    }
    if (result === "done" && await mineAt(p)) return true;
    failed(p, result === "done" ? "breaking it failed" : terrain.walledIn(p) ? "bedrock on every side" : "no safe way to dig there");
    if (terrain.walledIn(p)) scout.giveUp(p);
    if (result === "blocked" && escape.inLiquid()) { await unstick("under water, with no way to dig"); return false; }
    if (result !== "blocked") return false;
    // Blocked again and again without mining anything in between: that is this place, not the
    // ore. Trying all the other ores from here would only take minutes, so get away instead.
    // Not one step possible counts double; after a few such places in a row it is more patient.
    rooted += between(began, bot.entity.position) > 2 ? 1 : 2;
    if (rooted < 10 * Math.min(4, 1 + rootedPlaces)) { await wander(12); return false; }
    rooted = 0; rootedPlaces++;
    log("info", `no way to dig to anything here, leaving: ${burrow.surroundings()}`);
    if (cfg.where === "rtp") { atWork = false; return false; }
    await unstick("no way to dig from here"); await run.pause(5000);
    return false;
  }
  let rooted = 0, rootedPlaces = 0, boxedNote = 0;
  const touching = p => { const f = burrow.footing(); return Math.abs(p.x - f.x) + Math.abs(p.z - f.z) + Math.min(Math.abs(p.y - f.y), Math.abs(p.y - f.y - 1)) <= 1; };

  // Another request's blocks, only in passing: close by and touching air.
  async function mineBonus() {
    if (!batch) return false;
    const others = batch.goals.filter(g => g !== goal && g.got < g.count); if (!others.length) return false;
    if (!bonusAt || between(bonusAt, bot.entity.position) > 3) {
      const t = catalog.resolve(bot.registry, others.map(g => g.item)); bonusAt = bot.entity.position.clone();
      const opts = { matching: [...t.ids], point: bonusAt, maxDistance: 6, count: 16 };
      bonus = t.ids.size ? (lib.finder ? lib.finder.findBlocks(bot, opts) : bot.findBlocks(opts)) : [];
    }
    while (bonus.length) {
      const p = bonus.shift(), b = terrain.at(p);
      if (b && terrain.exposed(p) && terrain.mineable(b) && digger.inReach(p) && inSight(b) && tools.forBlock(b).ok && (!catalog.isLog(b.name) || isTree(b))) return mineAt(p);
    }
    return false;
  }

  async function wander(blocks) {
    for (let i = 0; i < 4; i++) {
      const [x, z] = HEADINGS[heading % 4], me = bot.entity.position;
      const goalAhead = new goals.GoalNearXZ(Math.floor(me.x + x * blocks), Math.floor(me.z + z * blocks), 4);
      try { await legs.walk(goalAhead, { ms: 30000, think: 1500 }); return true; }
      catch (e) { run.rethrow(e); if (between(me, bot.entity.position) > blocks / 3) return true; heading += Math.random() < 0.5 ? 1 : 3; }
    }
    return false;
  }
  let aim = null, hemmedIn = 0, noWayOn = 0;
  async function moveOn(blocks) {
    troubled();
    if (await wander(blocks)) { noWayOn = 0; return; }
    if (++noWayOn >= 3 && mayEdit()) { noWayOn = 0; return unstick("no way on from here"); }
    await run.pause(3000);
  }
  async function nothingHere() {
    if (!noneSince) noneSince = Date.now();
    const rtp = cfg.where === "rtp";
    if (rtp && cfg.rtpIfNoneMinutes && Date.now() - noneSince > cfg.rtpIfNoneMinutes * MINUTE) { log("info", "nothing to mine here for a while; teleporting on"); atWork = false; noneSince = 0; return; }
    // Just waiting is not being stuck. Moving about without getting anywhere is.
    searching = !cfg.explore || !mayEdit();
    try {
      if (!cfg.explore) { setStatus("waiting", `no ${target.words.map(pretty).join(", ")} in range; looking again in 10 s`); await run.pause(10000); return; }
      setStatus("searching", `no ${target.words.map(pretty).join(", ")} in range`);
      const level = cfg.branchY ?? target.band?.best ?? null;
      const spotted = async () => { await scout.refresh(); return scout.candidates(1, worthMining).length > 0 || isFull(); };
      if (level !== null && (cfg.mineMode === "xray" || cfg.branchY !== null) && mayEdit()) {
        const y = burrow.footing().y, inBand = target.band ? y >= target.band.low && y <= target.band.high : false;
        try {
          if (y !== level && !(levelFailures >= 3 && (inBand || cfg.branchY !== null))) {
            setStatus("searching", `digging to level ${level}`);
            const r = await burrow.toLevel(level, HEADINGS[heading % 4], { onStep: spotted });
            if (r === "blocked") { levelFailures++; heading++; if (levelFailures < 3 || !inBand) await moveOn(16); }
            return;
          }
          setStatus("searching", `tunnelling at level ${y}`);
          const from = bot.entity.position.clone(), r = await burrow.along(HEADINGS[heading % 4], 48, { onStep: spotted });
          if (between(from, bot.entity.position) > 3) hemmedIn = 0;
          if (r === "blocked") heading += hemmedIn ? 1 : Math.random() < 0.5 ? 1 : 3;
          // Water or air on every side: go somewhere else over ground.
          if (r === "blocked" && ++hemmedIn >= 3) { hemmedIn = 0; await moveOn(40); }
          return;
        } catch (e) { if (!e.needsTool) throw e; if (tools.missing(target).length) {
          toolLess = e.needsTool; await needTool();
          if (!trip) await moveOn(40);   // no tool to be had: look for something above ground
          return;
        } }
      }
      await moveOn(40);
    } finally { searching = false; }
  }

  async function needTool() {
    const b = toolLess; toolLess = null;
    if (!homeSet() || !tools.missing(target).length) { say(`skipping ${pretty(b.name)}: nothing the bot carries can mine it`, "alert"); scout.giveUp(b.position); return; }
    // Home had nothing better a moment ago: leave these blocks alone for a while.
    const asked = memory.toolFor ||= new Map();
    if (Date.now() - (asked.get(b.name)?.at || 0) < 30 * MINUTE) { scout.giveUp(b.position); return; }
    asked.set(b.name, { at: Date.now(), block: b });
    askTrip(`needs a better tool for ${pretty(b.name)}`);
  }

  async function mine() {
    if (loot.due(false, roomFor)) await collect();
    await scout.refresh();
    toolLess = null;
    const list = scout.candidates(16, worthMining);
    const now = list.find(p => { const b = terrain.at(p); return b && digger.inReach(p) && (inSight(b) || touching(p)); });
    if (now) { setStatus("working", `mining ${pretty(terrain.at(now).name)}`); if (!(await mineAt(now))) failed(now, "breaking it failed"); return; }
    if (list.length) toolLess = null;
    if (await mineBonus()) return;
    if (loot.due(true, roomFor)) { await collect(); return; }
    if (!list.length) { if (toolLess) return needTool(); return nothingHere(); }
    aim = list[0];
    try { await pursue(aim); aim = null; } catch (e) { if (!(e instanceof Interrupt) || e.kind !== "danger") aim = null; throw e; }
    if (toolLess) await needTool();
  }
  const roomFor = name => pack.freeSlots(bot) > 0 || pack.stacks(bot).some(i => i.name === name && i.count < (i.stackSize || 64));
  async function collect() { setStatus("working", "picking up drops"); await loot.collect({ room: roomFor, mayDig: mayEdit }); }

  // ---- Interruptions ----
  async function unstick(why) {
    // Standing in lava isn't a matter of being stuck: anything slower than getting out is cut short by the danger itself.
    if (cfg.avoidDanger && escape.touchesLava()) return handle(new Interrupt("danger", "lava"));
    state.unsticks = (state.unsticks || 0) + 1; state.phase = "unstick"; setStatus("stuck", why);
    say(`stuck (${why}) at ${showPos(bot.entity.position)}; getting it out`, "alert");
    try {
      await run.during("unstick", async () => {
        const land = async () => (escape.inLiquid() ? escape.toLand() : terrain.onTree() ? escape.offTree(0) : wander(10));
        const teleport = () => trips.random();
        const steps = cfg.where === "rtp" ? [teleport, land] : [land, teleport];
        for (const s of steps) if (await s()) { scout.reset(); if (s === teleport && cfg.where !== "rtp") atWork = false; return; }
        await run.pause(15000);
      });
    } finally { state.phase = "work"; }
  }
  async function emergency() {
    state.emergencies++; state.phase = "emergency"; setStatus("emergency", `health ${Math.round(bot.health)}`);
    say(`health is down to ${Math.round(bot.health)}`, "alert");
    try {
      await run.during("home", async () => {
        const from = bot.entity.position.clone();
        if (cfg.emergencyCommand) { await lib.teleport.teleportStill(bot, cfg.emergencyCommand, { waitMs: 5000 + cfg.teleportWaitSeconds * 1000, minDistance: 32, interrupted: run.interrupted, say }); run.check(); }
        const well = await base.recover(cfg.regainSeconds);
        if (between(from, bot.entity.position) > 32) atWork = false;
        if (!well) askTrip("health didn't recover", { flee: true });
      });
    } finally { state.phase = "work"; }
  }
  // Get away from a danger. When the same one keeps coming back while the bot hardly moves,
  // escaping doesn't work here, and something else has to.
  let peril = { at: null, times: 0, last: 0, since: 0 };
  async function getAway(kind) {
    const here = bot.entity.position.clone(), t = Date.now();
    if (!peril.at || between(peril.at, here) > 6 || t - peril.last > 20000) peril = { at: here, times: 0, last: t, since: t };
    peril.times++; peril.last = t;
    let moved = false;
    if (peril.times > 3) moved = await lastResort(kind);
    if (!moved) moved = await escape.from(kind);
    peril.last = Date.now();
    if (!moved) return;
    // Teleported: that is a new place to work at, if it works by random teleport anyway.
    peril.at = null; lastYield = Date.now(); arrived(); scout?.reset();
    atWork = cfg.where === "rtp" && moved !== "home" && !escape.lavaNear();
  }
  async function lastResort(kind) {
    const deadly = /^(lava|fire|burning|drowning)$/.test(kind);
    if (!deadly && peril.times < 8) { guard.mute(kind, 10000); return false; }   // a mob it can't get away from: work on, Combat may deal with it
    if (trips.justUsed()) { await sleep(Math.min(1000, 150 * peril.times)); return false; }
    log("info", `still ${kind} after ${peril.times} escapes in ${Math.round((Date.now() - peril.since) / 1000)} s; teleporting out`);
    say(`can't get away from the danger here (${kind}); using ${cfg.rtpCommand}`, "alert");
    if (await trips.random({ quick: true })) return "elsewhere";
    if (!deadly) guard.mute(kind, 30000);
    if (kind === "lava" && !escape.touchesLava()) return false;                  // out of it after all
    // The random teleport was refused or broken off by damage: home is a way out as well.
    return cfg.homeMethod === "command" && !!cfg.homeCommand && peril.times % 2 === 0 && await trips.home() ? "home" : false;
  }
  async function handle(why) {
    legs.halt();
    if (why.kind === "stop") return;
    if (heldByOther(bot) && why.kind !== "dead") why = { kind: "held" };
    if (why.kind === "danger") {
      state.escapes++; troubled();
      // The way to this block led into danger. Lava, fire or water: not that one again.
      if (aim) { if (/^(lava|fire|burning|drowning)$/.test(why.message)) { scout?.giveUp(aim); troubled(); } else failed(aim, why.message); }
 state.phase = "escape"; setStatus("danger", why.message);
      log("info", `danger: ${why.message}`);
      try { await run.during("escape", () => getAway(why.message)); } finally { state.phase = "work"; state.danger = null; aim = null; }
    } else if (why.kind === "yield" || why.kind === "held") {
      const combat = others.combat(), fighting = () => !!ask(() => combat?.isFighting?.(id), false), escaping = () => !!ask(() => combat?.isEscaping?.(id), false);
      await run.during("waiting", async () => {
        while (heldByOther(bot) || fighting() || escaping()) { setStatus(fighting() ? "fighting" : "escaping", "Combat & safety has the bot"); await run.pause(500); }
        if (!heldByOther(bot)) legs.halt(true);
        await run.pause(500);
      });
    } else if (why.kind === "stuck") await unstick(why.message);
    else if (why.kind === "health") { if (!trip) await emergency(); }   // with a trip waiting, that comes first
    else if (why.kind === "dead") {
      setStatus("died", "waiting to respawn"); say("died; going home to restock", "alert"); atWork = false; legs.halt();
      await run.during("escape", () => sleep(3000));
      for (let i = 0; i < 60 && !run.stopped && (!bot.entity || (bot.health ?? 0) <= 0); i++) await sleep(1000);
      lastSpot = null; guard.settle(); askTrip("died", { flee: true });
    }
  }
  const onDeath = () => run.signal("dead", "died");
  bot.on("death", onDeath);

  // ---- One look at the situation ----
  async function step() {
    if (!bot.entity?.position || !bot.registry || !bot.blockAt(bot.entity.position)) { setStatus("waiting", "for the world to load"); await run.pause(1000); return; }
    if (heldByOther(bot)) throw new Interrupt("held");
    if (batch?.deadline && Date.now() > batch.deadline + 15 * MINUTE) throw new JobOver("couldn't bring it home in time");
    if (batch) nextGoal(); else if (!target) aimAt(cfg.resources);
    if (startSpot === null) startSpot = bot.entity.position.clone();
    loot.remember();
    if (batch && !goal) { state.finishing = batch.finishing = true; if (!trip) { if (!homeSet()) { for (const g of batch.goals) if (!g.done) { g.done = true; env.onDelivered(g); } return finish("done"); } askTrip("the request is done", { soon: false }); } }
    const deferred = trip && trip.notBefore > Date.now();
    if (trip && !deferred) { await goHome(); if (batch && batch.goals.every(g => g.done)) finish("done"); else if (batch) batch.finishing = state.finishing = !batch.goals.some(g => g.got < g.count); return; }
    if (deferred && (batch?.finishing || isFull() || base.nearHome())) { setStatus("waiting", `to go home again (${trip.reason})`); await rest(Math.min(5000, trip.notBefore - Date.now())); return; }
    if (batch && batch.deadline && Date.now() > batch.deadline) {
      if (!batch.late) { batch.late = true; say(`the request took more than ${Math.round(batch.timeoutMs / MINUTE)} minutes; taking home what there is`, "alert"); if (homeSet()) { askTrip("the request ran out of time"); return; } }
      throw new JobOver(`gave up after ${Math.round(batch.timeoutMs / MINUTE)} minutes`);
    }
    if (!trip && memory.unload?.notBefore && Date.now() > memory.unload.notBefore) { delete memory.unload.notBefore; askTrip("unloading the haul"); return; }
    if (!batch && cfg.dumpBeforeSwitch && !trip && !memory.unload?.notBefore) { if (base.carried()) { askTrip("taking the earlier haul home first"); return; } store.clearSwitch(id); delete cfg.dumpBeforeSwitch; delete cfg.protect; rulesCache = null; }
    if ((bot.health ?? 20) < cfg.healthThreshold) return emergency();
    if (!batch && cfg.quantity > 0 && state.total >= cfg.quantity) return reachedQuantity();
    // Freshly out: junk that came along from the last place goes first.
    const fresh = atWork && justOut; if (fresh) justOut = false;
    await dropJunk(fresh);
    // Full of junk right after a login: that can go once it is at work, so no trip for it.
    const junkFirst = () => !atWork && !lastSpot && mayToss() && ofClass("junk").length > 0;
    if (isFull() && !junkFirst()) { if (await full()) return; }
    // Whatever the reason: no empty slot and nothing gained for minutes means the bag is the trouble.
    if (pack.freeSlots(bot) || !atWork) gainedAt = Date.now();
    else if (!trip && Date.now() - gainedAt > 3 * MINUTE) { gainedAt = Date.now(); log("info", `no empty slot and nothing picked up for minutes (${pack.describe(bot)})`); if (await full(true)) return; }
    if (!batch && cfg.homeAfter > 0 && !trip && pack.countOf(bot, i => rules().wanted.has(i.name)) >= cfg.homeAfter && Date.now() > (memory.unload?.notBefore || 0)) { askTrip(`carrying ${cfg.homeAfter} or more`); return; }
    if (!others.autoeat() && (bot.food ?? 20) <= cfg.eatAt) {
      if (!(await base.eatOne(false)) && bot.food <= 6 && homeSet() && !(memory.hungryTrip > Date.now() - 10 * MINUTE)) { memory.hungryTrip = Date.now(); askTrip("out of food"); return; }
    }
    if (!toolsChecked) {
      toolsChecked = true;
      if (homeSet() && base.hasStorage() && tools.missing(target).length && !(memory.toolTrip > Date.now() - 5 * MINUTE)) { memory.toolTrip = Date.now(); askTrip("fetching tools before starting"); return; }
    }
    if (terrain.onTree() && !target.trees && !(treeSince && !atWork && Date.now() - treeSince > MINUTE)) {
      if (!treeSince) treeSince = Date.now();
      setStatus("travelling", "getting down from a tree");
      if (!(await escape.offTree(treeSince))) await run.pause(1000);
      else treeSince = 0;
      return;
    }
    if (!terrain.onTree()) treeSince = 0;
    if (!atWork) return goToWork();
    if (cfg.where === "rtp") {
      if (Date.now() - lastYield > 10 * MINUTE) { log("info", "ten minutes without mining anything; teleporting on"); atWork = false; return; }
      if (placeIsBad()) { badPlaces++; log("info", "this is a poor place: nothing but trouble since the last block; teleporting on"); atWork = false; return; }
      if (Date.now() - oceanAt > 5000 && (escape.inLiquid() || Math.abs(bot.entity.position.y - 63) < 8)) { oceanAt = Date.now(); if (terrain.waterShare() >= 0.6) return leaveOcean(); }
    }
    await mine();
  }
  async function full(stale = false) {
    const still = () => stale ? pack.freeSlots(bot) === 0 : isFull();
    if (await handling.mergeStacks(run.check) && !still()) return false;
    if (await dropJunk(true) && !still()) return true;
    if (stale && !base.carried()) return false;
    const mustGo = batch || cfg.whenFull === "home" || ask(() => others.homeDump()?.autoWhenFull?.(), false);
    if (mustGo) { askTrip(`inventory full (${pack.describe(bot)})`); trip.notBefore = Math.min(trip.notBefore, Date.now()); return true; }
    if (!keptFullTold) { keptFullTold = true; say(`inventory full (${pack.describe(bot)}); mining on, as set`, "info"); }
    return false;
  }
  async function reachedQuantity() {
    if (homeSet() && !state.finishing) { state.finishing = true; askTrip(`gathered ${state.total} items`); const t = trip; try { await goHome(); } catch (e) { if (e instanceof Interrupt) { state.finishing = false; throw e; } } answer(t, { ok: false, message: "the job finished" }); trip = null; }
    finish("done", `gathered ${state.total} items`);
  }
  function finish(status, message = "") { if (finished) return; finished = true; setStatus(status, message); run.signal("stop"); env.onFinished({ status, message }); }

  // Rounds that end at once must not add up to a busy loop.
  async function breathe(started) {
    if (Date.now() - started > 20) { burst = 0; return new Promise(setImmediate); }
    if (++burst > 20) { if (Date.now() - burstNote > MINUTE) { burstNote = Date.now(); log("info", `nothing takes any time (${state.status}: ${state.detail}); slowing down`); } return sleep(1000); }
    return sleep(50);
  }
  async function loop() {
    let trouble = null;
    while (!run.stopped) {
      const started = Date.now();
      try {
        if (trouble) { const t = trouble; trouble = null; await handle(t); } else await step();
      } catch (e) {
        if (run.stopped) break;
        if (e instanceof Interrupt || e?.cancelled) { trouble = run.take() || (e instanceof Interrupt ? e : null); }
        else if (e instanceof JobOver) { finish("stopped", e.message); break; }
        else {
          setStatus("retrying", e.message); log("warn", `unexpected: ${e.message}`, { stack: String(e.stack || "").split("\n").slice(0, 6).join("\n") });
          say(`something went wrong (${e.message}); retrying in 5 s`, "alert");
          await run.pause(5000).catch(() => {});
        }
      }
      await breathe(started);
    }
  }

  let ended = null;
  return {
    state, run, base, batch, bot,
    get ended() { return ended; },
    start() { ended = loop().catch(e => log("warn", `the job ended: ${e.message}`)).finally(cleanUp); return ended; },
    async stop() { if (!finished) { finished = true; setStatus("stopped"); } run.signal("stop"); legs.halt(); if (trip) { answer(trip, { ok: false, message: "the job was stopped" }); trip = null; } await Promise.race([ended, sleep(10000)]); },
    requestTrip(reason, waiter) { askTrip(reason, { waiter }); run.signal("trip"); },
    goalsChanged() { rulesCache = null; bonusAt = null; },
    view() {
      return { status: state.status, detail: state.detail, phase: state.phase, gathered: state.gathered, total: state.total, mined: state.mined, homeTrips: state.homeTrips,
        emergencies: state.emergencies, escapes: state.escapes, tossed: state.tossed, ...(state.unsticks ? { unsticks: state.unsticks } : {}), ...(state.finishing ? { finishing: true } : {}),
        since: state.since, blocks: state.blocks, position: bot.entity?.position ? showPos(bot.entity.position) : null, ...(lastSpot ? { lastSpot: { x: Math.floor(lastSpot.x), y: Math.floor(lastSpot.y), z: Math.floor(lastSpot.z) } } : {}),
        health: bot.health ?? 0, food: bot.food ?? 0, freeSlots: bot.inventory ? pack.freeSlots(bot) : null, danger: state.danger, ghostsAvoided: state.ghosts };
    }
  };
  function cleanUp() {
    if (trip) { answer(trip, { ok: false, message: "the job ended" }); trip = null; }
    guard.stop(); foes.stop(); loot.stop(); scout?.stop(); legs.restore(); bot.removeListener("death", onDeath);
    try { undoDigTime?.(); } catch {}
  }
}
module.exports = { createJob };
