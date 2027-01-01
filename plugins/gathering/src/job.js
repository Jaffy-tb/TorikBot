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
const { createPlace } = require("./place");
const { createDig } = require("./dig");
const { distanceTo } = require("./boxes");
const { createNether, NETHER } = require("./nether");
const { heldByOther } = require("./hold");
const { LAVA, WATER } = require("./cells");

const MINUTE = 60000;
const RETRY_MINUTES = [10, 20, 40, 60];

// env: { bot, id, cfg, db, store, chestList, others, lib, speed, goals, Movements, turnstile, combining,
//        memory, batch, carried, say, log, relogin, onFinished(reason), onDelivered(goal),
//        site, live(), zoneOf(p), nearBase(p), allTeleport(), remember(changes) (digging out a box: see dig.js and site.js) }
function createJob(env) {
  const { bot, id, cfg, store, others, lib, speed, goals, turnstile, memory, batch, carried, site = null } = env;
  // What may not go home has to go somewhere. `cfg` is this job's own copy.
  if (cfg.onlyWanted) { if (cfg.dropUnwanted === "off") cfg.dropUnwanted = "full"; delete cfg.dropJunkBeforeHome; }
  cfg.wayHome ??= cfg.homeMethod === "command" ? cfg.homeCommand : "";   // also for a batch that isn't brought home
  const say = env.say, log = env.log;
  const state = {
    status: "starting", detail: "", phase: "work", gathered: {}, total: 0, mined: 0, homeTrips: 0, emergencies: 0, escapes: 0,
    tossed: 0, ghosts: 0, danger: null, since: Date.now(), blocks: [], lastSpot: null
  };
  const setStatus = (status, detail = "") => { state.status = status; state.detail = detail; };
  const run = createRun({ onInterrupt: () => legs?.halt() });
  let legs, scout, target, goal = null;
  let trip = null, atWork = !!env.batch?.there, startSpot = null, lastSpot = null;
  let toolsChecked = false, lastToss = 0, lastTossNote = 0, treeSince = 0, oceanAt = 0, keptFullTold = false, nearTold = false;
  let lastYield = Date.now(), noneSince = 0, heading = Math.floor(Math.random() * 4), searching = false, resting = false, levelFailures = 0;
  const place = createPlace({ plentiful: () => !!target && !target.band && !target.trees && !target.plants, band: () => !!(target?.band || target?.layer) });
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
  // On a request, what the bot's own job had gathered so far goes home too, but nothing is added to it.
  let bagAtStart = null;
  const securedMost = name => {
    if (!cfg.onlyWanted || !batch || carried.has(name)) return Infinity;
    if (!bagAtStart && bot.inventory) { bagAtStart = new Map(); for (const i of pack.stacks(bot)) bagAtStart.set(i.name, (bagAtStart.get(i.name) || 0) + i.count); }
    return bagAtStart?.get(name) || 0;
  };
  function rules() {
    if (rulesCache) return rulesCache;
    const reg = bot.registry, words = new Set([...(cfg.protect || [])]);
    if (batch) for (const r of env.ownResources) words.add(r);
    const secured = new Set(words.size ? catalog.resolve(reg, [...words]).items : []);
    for (const n of carried) secured.add(n);
    const own = target || catalog.resolve(reg, cfg.resources);   // items can arrive before the first look around
    const wanted = new Set(batch ? batch.goals.map(g => g.item) : own.items);
    // On the way to the Nether, what the portal takes stays with the bot. After that it goes home like the haul.
    const bound = errand || (batch ? batch.goals.some(g => g.got < g.count && worldFor(g.item) === NETHER) : own.world === NETHER);
    if (errand) wanted.add("obsidian");
    return rulesCache = { cfg: bound ? { ...cfg, keepItems: [...(cfg.keepItems || []), ...nether.KEEP] } : cfg, wanted, secured, deliver: new Set(batch ? batch.goals.map(g => g.item) : carried), room: env.stockRoom, raw: name => !!ask(() => others.autoeat()?.isRaw?.(name), false), securedMost };
  }
  const worldFor = item => catalog.resolve(bot.registry, [item]).world || "overworld";
  const isWanted = n => rules().wanted.has(n) || (!(batch && cfg.onlyWanted) && rules().secured.has(n));

  // What the bot picks up next: what the block it goes for turns into (without a name: the nearest
  // one), else anything it was asked to gather.
  const nextBlock = () => { const p = scout?.candidates(1, worthMining)[0]; return p && terrain.at(p)?.name; };
  function coming(block = nextBlock()) {
    const wanted = rules().wanted, b = block && bot.registry.blocksByName[block];
    const names = b ? catalog.dropsOf(bot.registry, block, tools.level(tools.forBlock(b).item, "silk_touch") > 0).filter(n => wanted.has(n)) : [];
    return names.length ? new Set(names) : wanted;
  }
  // A box holds all kinds of things, so there it takes an empty slot.
  const isFull = block => site ? pack.freeSlots(bot) <= 1 && base.carried() > 0 : pack.freeSlots(bot) === 0 && pack.isFull(bot, coming(block));

  function onPickup(name, count) {
    gainedAt = Date.now();
    if (!rules().wanted.has(name)) return;
    if (errand && !batch?.goals.some(g => g.item === name)) { lastYield = activity = Date.now(); return; }   // for the portal, not part of the haul
    state.gathered[name] = (state.gathered[name] || 0) + count; state.total += count; lastYield = Date.now(); activity = Date.now();
    if (!batch) return;
    for (const g of batch.goals) if (g.item === name) { g.got += count; if (g.got >= g.count) rulesCache = null; }
  }
  let activity = 0, gainedAt = Date.now();
  const loot = createLoot({ bot, run, cfg, goals, legs: { walk: (...a) => legs.walk(...a), push: (...a) => legs.push(...a) }, tunnel: (...a) => burrow.go(...a), safe: p => !cfg.avoidDanger || !(lavaBy(p) || terrain.fireBy(p.floored()) || sunk(p)), theirs: (p, since) => !!box && box.theirs(p, since), isWanted, onPickup });

  // Fallen to the bottom, three or more under the surface: only for a bot that works down there anyway.
  const sunk = p => { if (minedWet) return false; const c = p.floored(); return [0, 1, 2].every(y => terrain.look(c.x, c.y + y, c.z) & WATER); };
  // Lava in, next to or right under a place: a drop there is lost, and not worth stepping up to.
  const lavaBy = p => { const c = p.floored(); return [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0], [0, -2, 0]].some(([x, y, z]) => terrain.look(c.x + x, c.y + y, c.z + z) & LAVA); };

  const base = createBase({ ...env, run, legs: { walk: (...a) => legs.walk(...a) }, tools, handling, rules, setStatus, away: () => !!site && distanceTo(site.box, bot.entity.position) <= 2.1,
    holdBack: () => !mayToss() || memory.junkHome ? false : cfg.onlyWanted ? (lastSpot && base.nearHome(lastSpot) ? "room" : "always") : !!lastSpot && !state.finishing && !trip?.waiters.length && !base.nearHome(lastSpot) });
  const mayEdit = () => !site && !base.nearHome();
  legs = createLegs({ ...env, run, terrain, foes, noEdits: p => site ? box.closed(p) : base.nearHome(p) });
  const digger = createDigger({ bot, run, cfg, speed, tools, handling, terrain, guarded: legs.guarded, eating: () => !!ask(() => others.autoeat()?.isEating?.(id), false), stats: state, say, log });
  let minedWet = false;
  const burrow = createBurrow({ bot, run, legs, digger, terrain, goals, log, pileCost: c => loot.pileCost(c),
    tooHard: b => b.name === "obsidian" && !site && !target?.ids.has(b.type) || !!b.harvestTools && !tools.forBlock(b).ok && tools.carried("pickaxe").length > 0,
    // Only when nothing will want to walk back up: home is a command away and the way to work doesn't lead back here.
    mayDrop: () => ((cfg.homeMethod === "command" && !!cfg.homeCommand) || batch?.keep) && (!nether.here() || nether.canHome()) && (batch || cfg.afterHome !== "last") });
  const trips = createTrips({ bot, run, cfg, legs, teleport: lib.teleport, base, say, memory, lavaNear: () => escape.lavaNear(), prospect, water: { inside: () => escape.afloat(), steady: n => escape.steady(n), keepUp: () => escape.keepUp() } });
  const escape = createEscape({ bot, run, cfg, goals, legs, digger, terrain, foes, trips, memory, say });
  const box = site && createDig({ ...env, run, terrain, legs, digger, tools, handling, loot, trips, base, setStatus, landing: () => store.landing(id), aimAt: p => { aim = p; }, active: () => { activity = lastYield = Date.now(); place.mined(); },
    asWait: async fn => { searching = resting = true; try { return await fn(); } finally { searching = resting = false; } } });
  // For what is only found in the Nether. errand: it is still getting the obsidian for its portal.
  let errand = false, netherFails = 0;
  const nether = createNether({ ...env, run, legs, digger, burrow, terrain, handling, tools, trips, base, setStatus, progress: () => { activity = lastYield = Date.now(); } });
  if (batch?.there) nether.landed();
  const over = () => nether.here() && store.isOver(id);   // it went there itself. A bot somebody brought there works like anywhere else
  const hops = () => cfg.where === "rtp" && !over();   // over there it never teleports on: that would take another portal
  const netherBound = () => cfg.nether !== false && target?.world === NETHER || errand;
  const misplaced = () => site ? over() && site.box.dimension !== NETHER : errand ? nether.here() : target.world === NETHER ? cfg.nether !== false && !nether.here() : (over() || !!batch && (cfg.where === "rtp" || batch.keep)) && nether.here();
  const guard = createGuard({
    bot, id, cfg, terrain, foes, others, signal: (kind, why) => { if (kind === "danger") state.danger = why; run.signal(kind, why); }, progress: () => activity,
    // Mobs and creepers don't wait until a stuck bot is free either.
    situation: () => ({ atWork: (state.phase === "work" && run.mode === "work") || run.mode === "unstick", wary: state.phase === "emergency", judged: state.phase === "work" && run.mode === "work" && !resting && !!target, searching, fighting: state.status === "fighting" })
  });

  // Ore that only some biomes have (a list of biomes is set): is there enough of it within sight?
  // null when that can't be told. Some servers hide ore, so none in sight only counts once this
  // bot has seen ore that way.
  const oreByBiome = () => cfg.where === "rtp" && cfg.biomes.length > 0 && cfg.mineMode === "xray" && !!target?.band && !target.trees;
  async function prospect() {
    if (!oreByBiome()) return null;
    const far = await scout.far();
    if (far) memory.seesOre = true;
    return far && far.count >= 8 ? true : memory.seesOre ? false : null;
  }
  // Nothing near: go to where there is more, or leave if there is none. True when it did either.
  async function goFar(spotted) {
    if (!oreByBiome()) return false;
    const far = await scout.far(), p = far?.p;
    if (!p) {
      if (!memory.seesOre || Date.now() - place.since() < 15000) return false;
      log("info", "no ore in sight anywhere around here; teleporting on"); atWork = false; noneSince = 0; return true;
    }
    memory.seesOre = true;
    setStatus("searching", `going to a place with more ${target.words.map(pretty).join(", ")}`);
    const near = () => between(p, bot.entity.position) < cfg.searchRadius * 0.7;
    try { await legs.walk(new goals.GoalNearXZ(p.x, p.z, 12), { ms: legs.timeFor(p), think: 2000 }); } catch (e) { run.rethrow(e); }
    if (!near() && mayEdit() && await burrow.toBlock(p, near, { onStep: spotted }) === "blocked") { scout.giveUp(p); place.trouble(); }
    return true;
  }

  // ---- Targets ----
  function aimAt(words) {
    if (site) return void aimAtBox();
    target = catalog.resolve(bot.registry, words);
    rulesCache = null;
    if (!target.blocks.length) throw new JobOver(target.unknown.join("; ") || "nothing to gather");
    scout?.stop();
    scout = createScout({ bot, cfg: errand ? { ...cfg, minY: null, maxY: null } : cfg, target, finder: lib.finder, turnstile, terrain, log });
    state.blocks = target.blocks; failures.clear(); trees.clear(); noneSince = 0; levelFailures = 0;
  }
  // Everything in the box is wanted, except what would be taken for the bot's own tools and food.
  function aimAtBox() {
    const reg = bot.registry, items = new Set(Object.keys(reg.itemsByName).filter(n => !pack.GEAR.test(n) && !reg.foodsByName?.[n]));
    target = { words: ["the box"], get blocks() { return [...new Set(["stone", "dirt", ...site.kinds])]; }, ids: new Set(), items, unknown: [], band: null, layer: null, trees: true, plants: false };
    rulesCache = null; state.blocks = [];
    scout = { giveUp: p => site.failed(p), forget() {}, reset() { box.lost(); }, stop() {}, candidates: () => [], refresh: async () => {} };
  }
  let homeAsked = 0;
  async function digBox() {
    // Most of it is picked up while walking and digging on.
    if (loot.due(false, roomFor, 45000)) await collect();
    const r = await box.round(); aim = null;
    if (r?.needsTool) return needPickaxe(r.needsTool);
    if (r?.over) throw new JobOver(r.over);
    if (r?.goHome) return void askTrip("to see that its way home works before the stairs go");
    if (r !== "out" && r !== "done") return;
    if (loot.due(true, roomFor)) return collect();
    const said = r === "done" ? "the box is dug out" : "nothing left for this bot to do";
    // Never left behind in the pit: the stairs may be gone.
    if (homeSet() && (box.inPit() ? homeAsked++ < 3 : base.carried() && !homeAsked++)) { state.finishing = true; askTrip(said); return; }
    finish(r, said);
  }
  async function needPickaxe(block) {
    if (bagUnknown()) return void await rest(200);
    if (homeSet() && !(memory.toolTrip > Date.now() - 10 * MINUTE)) { memory.toolTrip = Date.now(); askTrip("it needs a pickaxe"); return; }
    if (Date.now() - toolTold > 5 * MINUTE) { toolTold = Date.now(); say(`it needs a ${tools.simplest(block)} to dig out ${site.box.name}; give it one`, "alert"); }
    setStatus("waiting", `for a ${tools.simplest(block)}`); await rest(5000);
  }
  function nextGoal() {
    // All that this world has first: going from one to the other is the dear part.
    const left = batch.goals.filter(g => g.got < g.count), open = left.find(g => worldFor(g.item) === nether.worldOf()) || left[0] || null;
    if (open === goal) return;
    goal = open; errand = false;
    if (!open) { rulesCache = null; if (batch.goals.some(g => worldFor(g.item) === NETHER)) for (const n of nether.KEEP) if (cfg.onlyWanted && pack.countOf(bot, i => i.name === n)) carried.add(n); return; }
    say(`gathering ${open.count} ${pretty(open.item)}`, "info");
    aimAt([open.item]); toolsChecked = false;
  }
  function setErrand(on) {
    if (errand === on) return;
    errand = on; aimAt(on ? ["obsidian"] : batch ? [goal.item] : cfg.resources);
    if (on) { toolsChecked = true; say("getting obsidian for a portal to the Nether", "info"); }
  }
  const isTree = b => {
    const k = keyOf(b.position);
    if (!trees.has(k)) { if (trees.size > 2000) trees.clear(); trees.set(k, terrain.partOfTree(b)); }
    return trees.get(k);
  };
  let toolLess = null;     // a block no carried tool can harvest
  let toolTold = 0;
  const unfit = new Map(); // kinds of blocks like that, left alone until then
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
    if (b.harvestTools && !tools.forBlock(b).ok) { if (!(unfit.get(b.name) > Date.now())) toolLess = b; return false; }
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
    if (batch?.keep) {   // whoever asked for it takes the bot from here; after dying it starts over
      trip = null; memory.tripEnded = Date.now(); checkGoals(); answer(t, { ok: false, message: "it is out gathering for another job" });
      if (t.reason === "died") return false;
      throw new JobOver(t.reason);
    }
    if (!homeSet()) {
      say(`it should go home (${t.reason}), but it has no home yet. Set one on the Gathering page`, "alert");
      answer(t, { ok: false, message: "this bot has no home yet" });
      trip = null; await rest(MINUTE); return false;
    }
    state.phase = "home"; atWork = false; base.landed = null; box?.leave();
    try {
      return await run.during("home", async () => {
        if (!t.flee && mayToss() && !base.nearHome() && lastSpot) await tossJunk();
        setStatus("going home", t.reason);
        say(`going home: ${t.reason}`, "info");
        nether.gone();
        // A way home on foot starts in the world home is in.
        if (over() && !nether.canHome() && store.landing(id)?.world !== NETHER && !(await nether.leave({ homeward: true }))) { t.tries++; t.notBefore = Date.now() + 30000; return false; }
        // Nothing went in from where it stood: on a roof, say, where the chest is close and still out of reach.
        if (memory.unload?.afresh) { memory.unload.afresh = false; if (base.isHome() === true) await trips.afresh(); }
        let arrived = await trips.home();
        // Waiting for it to appear at home is no use over there without a command: it leaves first, see above.
        if (!arrived && over() && !nether.canHome() && store.landing(id)?.world !== NETHER) return false;
        arrived ||= await waitUntilHome();
        // Only now it turned out that the server has no command for it: then it leaves the Nether first.
        if (arrived && over() && !nether.canHome() && store.landing(id)?.world !== NETHER) return false;
        if (arrived && nether.here()) store.setOver(id, false);   // its home is over there
        await cameBack();
        if (!arrived) {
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
        memory.junkHome = false; if (!u.failed) memory.junkStuck = 0;
        log("info", `trip home (${t.reason}): ${u.stored ? `put ${u.stored} items away` : u.problem || "nothing to put away"}`);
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
    const m = trouble(), free = pack.freeSlots(bot); m.afresh = true;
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
// Whoever asked for something hears that it won't come. Its own job goes on trying now and then: it stood still for
    // hours once after giving up here, and a /home by hand was all it took.
    if (m.full > (cfg.fullRetries ?? 5)) {
      const what = `the inventory is full and can't be unloaded: ${u.problem}. It carries ${pack.describe(bot)}`;
      answer(t, { ok: false, message: u.problem, left: u.left });
      if (batch) { memory.unload = null; throw new JobOver(what); }
      const minutes = RETRY_MINUTES[Math.min(m.later++, RETRY_MINUTES.length - 1)];
      say(`${what}. Trying again in ${minutes} minutes`, "alert"); log("warn", `${what}; next try in ${minutes} minutes`);
      return again(minutes * MINUTE);
    }
    if (u.unusable && m.full % 2 === 0) { if (m.logins < 2) return relogin(); say(`the dump chest can't be used (${u.problem}); trying again in 10 minutes`, "alert"); return again(10 * MINUTE); }
    const soon = m.full === 1;
    say(`full, and nothing went into the chest: ${u.problem}. Trying again ${soon ? "right away" : "in a minute"}${trips.freshStart() ? `, by ${trips.freshStart()} first` : ""}`, "alert");
    return again(soon ? 3000 : MINUTE);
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
    if (netherBound() && !bot.torikAlone?.()) await nether.pack();
    toolsChecked = true;
    equipped();
    await base.food();
    if (cfg.where !== "here" && trips.onFoot()) { await bot.torikElytra?.supply?.({ interrupted: run.interrupted }); run.check(); }   // an elytra and rockets, if Settings lets it glide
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
  let justOut = false, lastClaim = 0, lastMerge = 0;
  // Having just dug out the block below, it is still falling: a gap made now would be a block too high.
  async function landed() {
    for (let i = 0, y; i < 20 && !escape.inLiquid(); i++) {
      y = bot.entity.position.y; await run.pause(100);
      if (bot.entity.onGround && Math.abs(bot.entity.position.y - y) < 0.01) return;
    }
  }
  async function toss(items, makeRoom = true) {
    // Deep in rock there is often no side open far enough: make one, or it would all go home.
    // Never to where it goes next: it would walk over the pile and pick everything up again.
    if (makeRoom && loot.onPile()) await wander(8);
    await landed();
    const next = scout?.candidates(1, worthMining)[0] || null, side = pack.openSide(bot, next);
    let cramped = false;
    if (makeRoom && !base.nearHome() && side && (side.room < 3 || side.inTheWay)) { try { cramped = !(await burrow.niche(next)); await landed(); if (!cramped && pack.openSide(bot, next)?.room < 3) cramped = !(await burrow.niche(next)); } catch (e) { run.rethrow(e); cramped = true; } }
    const r = await handling.toss(items, run.check, loot.pickups, next);
    if (r.gone) { memory.junkStuck = 0; state.tossed += r.gone; loot.threw(r.side); }
    // With room to spare it only looked whether this is an open spot; that it isn't is no news.
    if (r.why && (makeRoom || r.side) && Date.now() - lastTossNote > MINUTE) { lastTossNote = Date.now(); log("info", `unwanted items: ${r.why}${cramped ? `; no gap could be dug` : ""} (${burrow.surroundings()}; facing ${Number.isFinite(bot.entity.yaw) ? Math.round(bot.entity.yaw * 57.3) : "nowhere"}, ${[bot.entity.position.x, bot.entity.position.y, bot.entity.position.z].map(v => (v - Math.floor(v)).toFixed(2)).join("/")} into its block)`); }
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
    const junk = ofClass("junk");
    // Stone that storage could still use never costs a trip of its own: nine stacks at most stay when room runs out.
    if (free <= 1 && junk.length < 6) junk.push(...ofClass("filler").sort((a, b) => b.count - a.count).slice(9));
    // Every slot is taken and one or two hold junk: no reason to stop as long as the haul still fits.
    if (!must && junk.length < 3 && since < MINUTE && !isFull()) return false;
    // A few pieces aren't worth stopping for, and beside an old pile they would only be swapped for that.
    if (!junk.length || (!must && how !== "always" && (junk.length < 5 || loot.onPile()))) return false;
    lastToss = Date.now(); setStatus("working", "dropping unwanted items");
    const gone = await toss(junk, must || free <= 3);   // with room to spare it can wait for an open spot
    if (gone && !batch?.keep && (!netherBound() || nether.here())) await handling.reserveSlots(pack.sortOut(bot, rules()), rules().wanted, run.check, coming());
    return gone > 0;
  }

  // One of what it mines in every free slot, as soon as it has enough of it: from then on only that
  // can fill the bag. Not with several kinds on board, where the next kind would find no slot.
  async function claimSlots() {
    const free = pack.freeSlots(bot);
    if (!free || trip || (netherBound() && !nether.here()) || batch?.keep || !mayToss() || base.nearHome() || Date.now() - lastClaim < MINUTE) return;
    // It needs a slot with building blocks more than that: once there is none, no more can come in.
    if (cfg.keepBlocks > 0 && !pack.stacks(bot).some(i => pack.BUILDING.has(i.name))) return;
    const { wanted } = rules(), next = coming(), have = pack.stacks(bot).filter(i => wanted.has(i.name));
    if (new Set(have.map(i => i.name)).size !== 1 || !next.has(have[0].name) || !have.some(i => i.count > free)) return;
    lastClaim = Date.now();
    await handling.reserveSlots(pack.sortOut(bot, rules()), wanted, run.check, next);
  }

  // ---- Getting to the work place ----
  async function rest(ms) { resting = true; try { await run.pause(ms); } finally { resting = false; } }
  // To the Nether. What is missing for a portal is collected first, as work like any other.
  async function cameBack() { if (!nether.here() && store.isOver(id)) { store.setOver(id, false); await nether.dress(); } }
  async function goToNether() {
    let r = null; resting = true;
    try { r = await nether.travel(); }
    catch (e) { run.rethrow(e); if (e.needsTool) throw e; if (e instanceof JobOver && batch) throw e; log("info", `on the way to the Nether: ${e.message}`); if (e instanceof JobOver) { say(e.message, "alert"); setStatus("waiting", e.message); await rest(MINUTE); return; } }
    finally { resting = false; }
    if (!r) { if (++netherFails > 12) { netherFails = 0; if (batch) throw new JobOver("it couldn't get to the Nether"); await rest(5 * MINUTE); } else await rest(3000); return; }
    netherFails = 0; setErrand(r === "obsidian");
    atWork = justOut = true; lastSpot = bot.entity.position.clone(); lastYield = Date.now(); noneSince = 0; place.arrived(); scout.reset(); failures.clear(); levelFailures = 0;
  }
  async function goToWork() {
    if (netherBound() && !errand && !nether.here()) return goToNether();
    if (misplaced()) { if (!(await nether.leave({ homeward: !batch }))) await rest(10000); return; }
    if (target.world === NETHER && over()) { atWork = justOut = true; lastSpot = bot.entity.position.clone(); lastYield = Date.now(); noneSince = 0; place.arrived(); scout.reset(); return; }
    if (site) { atWork = justOut = true; lastSpot = bot.entity.position.clone(); box.lost(); return; }   // it finds its own way
    setStatus("travelling", cfg.where === "rtp" ? cfg.rtpCommand : "to the work place");
    const back = !batch && cfg.afterHome === "last" && lastSpot;
    try {
      if (back) await trips.toSpot(lastSpot.floored(), 2);
      else if (cfg.where === "rtp") { resting = true; try { if (!(await trips.toWorkByTeleport(() => !!batch && Date.now() > batch.deadline))) return; } finally { resting = false; } lastYield = Date.now(); noneSince = 0; place.arrived(); }
      else if (cfg.where === "location") await trips.toSpot(cfg.location, 2);
      else if (startSpot && between(startSpot, bot.entity.position) > 3) await trips.toSpot(startSpot.floored(), 1);
    } catch (e) {
      run.rethrow(e);
      say(`couldn't get to the work place: ${e.message}. Trying again in 30 s`, "alert");
      await rest(30000); return;
    }
    atWork = justOut = true; lastSpot = bot.entity.position.clone(); scout.reset(); failures.clear(); levelFailures = 0;
    if (errand) { nether.landed(); if (nether.way()) { setErrand(false); atWork = false; } }   // a lit portal right here: no obsidian needed
  }
  async function leaveOcean() {
    for (let i = 0; i < 10; i++) {
      setStatus("travelling", "leaving the ocean");
      if (escape.inLiquid()) await escape.toLand();
      if (await trips.random()) { atWork = !escape.lavaNear(); scout.reset(); lastYield = Date.now(); place.arrived(); if (terrain.waterShare() < 0.6) return; continue; }
      await rest(30000);
    }
  }

  // ---- Mining ----
  async function mineAt(p) {
    const b = terrain.at(p), wet = !!(terrain.look(p.x, p.y + 1, p.z) & WATER), r = await digger.breakAt(p);
    if (r === "mined") minedWet = wet;
    if (r === "mined") { rooted = rootedPlaces = 0; place.mined(); activity = lastYield = Date.now(); noneSince = 0; lastSpot = bot.entity.position.clone(); loot.dug(p); failures.delete(keyOf(p)); scout.forget(p); return true; }
    if (r === "gone") { scout.forget(p); return true; }
    if (r === "notool") toolLess = b;
    return false;
  }
  function failed(p, why, took = 0) {
    place.trouble(took);
    const k = keyOf(p), n = (failures.get(k) || 0) + 1, name = terrain.at(p)?.name || "a block";
    failures.set(k, n);
    if (n < (cfg.mineMode === "legit" ? 1 : 3)) return;
    scout.giveUp(p); failures.delete(k);
    // What can't be reached on a tree, can't be reached higher up on it either.
    if (catalog.isLog(name) && p.y > bot.entity.position.y) for (let up = p.offset(0, 1, 0); catalog.isLog(terrain.at(up)?.name || ""); up = up.offset(0, 1, 0)) scout.giveUp(up); log("info", `giving up on ${name}: ${why}`);
  }
  // Go to a block and mine it, whichever way suits it.
  // Sand and gravel it has just loosened comes down first, before the bot walks there.
  async function calm() { for (let i = 0; i < 40 && terrain.falling(bot.entity.position.offset(-0.5, 0, -0.5), 3); i++) await run.pause(60); }
  // Standing on what it wants, over a drop, or under loose blocks that rest on it: a step to the
  // side, and it can be mined from there.
  const wrongSpot = p => digger.overDrop(p) || (digger.inReach(p) && terrain.bringsDown(p));
  async function stepAside(p) {
    for (const h of HEADINGS) {
      if (!mayEdit() || !wrongSpot(p)) return;
      try { await burrow.along(h, 1); } catch (e) { run.rethrow(e); }
    }
  }
  async function pursue(p) {
    const t0 = Date.now(); await calm();
    if (wrongSpot(p)) await stepAside(p);
    const b = terrain.at(p), name = b ? b.name : target.blocks[0], reachable = () => { const now = terrain.at(p); return !!now && digger.inReach(p) && !digger.overDrop(p) && !terrain.bringsDown(p) && (inSight(now) || touching(p)); };
    setStatus("working", `going for ${pretty(name)}`);
    const onFoot = cfg.mineMode === "legit" || catalog.PLANT.test(name) || catalog.isLog(name) || (b && terrain.exposed(p) && between(p, bot.entity.position) < 40);
    const tunnel = cfg.mineMode === "xray" && !catalog.PLANT.test(name) && !catalog.isLog(name) && mayEdit();
    let why = "no way to it";
    // Digging there takes no route planning, so where that's possible one short look for a
    // walk is enough, and none once that failed for this block.
    const kinds = tunnel ? (failures.has(keyOf(p)) ? [] : ["plain"]) : mayEdit() ? ["plain", "work"] : ["plain"];
    if (onFoot) {
      const reach = Object.assign(new goals.GoalNear(p.x, p.y, p.z, 1), {
        // Not from on top of it, when there is nothing below.
        isEnd: n => !(n.x === p.x && n.z === p.z && n.y === p.y + 1 && terrain.fallFrom(p) >= 3) && Math.hypot(n.x + 0.5 - p.x - 0.5, n.y + 1.62 - p.y - 0.5, n.z - p.z) <= digger.REACH - 0.4 && (terrain.at(new Vec3(n.x, n.y, n.z))?.boundingBox !== "block")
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
      failed(p, why, Date.now() - t0); return false;
    }
    const flat = Math.hypot(p.x - bot.entity.position.x, p.z - bot.entity.position.z);
    // A long way over open ground is quicker on foot; dig from there.
    if (flat > 24 && bot.entity.position.y > p.y) { try { await legs.walk(new goals.GoalNearXZ(p.x, p.z, 8), { ms: legs.timeFor(p), think: 2000 }); } catch (e) { run.rethrow(e); } }
    let result; const began = bot.entity.position.clone();
    try { result = await burrow.toBlock(p, reachable, { onStep: () => { return misplaced() || !target.ids.has(terrain.at(p)?.type ?? -1) && !!terrain.at(p) || isFull(name); }, maxSteps: 30 + 3 * Math.ceil(flat + Math.abs(p.y - bot.entity.position.y)) }); }
    catch (e) { if (!e.needsTool) throw e; if (tools.missing(target).length) toolLess = e.needsTool; else { failed(p, e.message); await wander(12); } return false; }
    if (result === "stopped") return true;
    // Across a gap, say: a planned route can bridge it.
    if (result === "blocked" && onFoot && !failures.has(keyOf(p)) && !escape.inLiquid()) {
      try { await legs.walk(new goals.GoalGetToBlock(p.x, p.y, p.z), { kind: "work", ms: legs.timeFor(p), think: 2000 }); if (reachable()) result = "done"; } catch (e) { run.rethrow(e); }
    }
    if (result === "done" && await mineAt(p)) return true;
    failed(p, result === "done" ? "breaking it failed" : terrain.walledIn(p) ? "bedrock on every side" : "no safe way to dig there", Date.now() - t0);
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
    if (hops()) { atWork = false; return false; }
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
    place.trouble();
    if (await wander(blocks)) { noWayOn = 0; return; }
    if (++noWayOn >= 3 && mayEdit()) { noWayOn = 0; return unstick("no way on from here"); }
    await run.pause(3000);
  }
  async function nothingHere() {
    if (!noneSince) noneSince = Date.now();
    const rtp = hops();
    if (rtp && cfg.rtpIfNoneMinutes && Date.now() - noneSince > cfg.rtpIfNoneMinutes * MINUTE) { log("info", "nothing to mine here for a while; teleporting on"); atWork = false; noneSince = 0; return; }
    // Just waiting is not being stuck. Moving about without getting anywhere is.
    searching = !cfg.explore || !mayEdit();
    try {
      if (!cfg.explore) { setStatus("waiting", `no ${target.words.map(pretty).join(", ")} in range; looking again in 10 s`); await run.pause(10000); return; }
      setStatus("searching", `no ${target.words.map(pretty).join(", ")} in range`);
      // Only a world that goes down that far has the layer: not the Nether, the End or an old version's world.
      const layer = target.layer && !(bot.game?.minY > target.layer.best) ? target.layer : null;
      const band = target.band && !(bot.game?.minY > target.band.best) ? target.band : null;
      const level = (errand ? null : cfg.branchY) ?? (band || layer)?.best ?? null;
      const spotted = async () => { await scout.refresh(); return scout.candidates(1, worthMining).length > 0 || isFull() || misplaced() || !!(errand && nether.pool.ready() && await nether.pool.find()); };
      if (level !== null && (cfg.mineMode === "xray" || cfg.branchY !== null || layer) && mayEdit()) {
        try { if (await goFar(spotted)) return; } catch (e) { if (!e.needsTool) throw e; toolLess = e.needsTool; return needTool(); }
        const y = burrow.footing().y, inBand = band ? y >= band.low && y <= band.high : !!layer && y <= layer.high;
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
      // Straight on through the netherrack: it is quicker than looking for a way over ground, and nothing meets it there.
      if (nether.here() && cfg.mineMode === "xray" && mayEdit()) {
        const from = bot.entity.position.clone(); let r;
        try { r = await burrow.along(HEADINGS[heading % 4], 48, { onStep: spotted }); } catch (e) { if (!e.needsTool) throw e; r = "blocked"; }
        if (r !== "blocked" || between(from, bot.entity.position) > 8) return;
        heading++;
      }
      await moveOn(40);
    } finally { searching = false; }
  }

  // Right after a login the server hasn't sent the bag yet: an empty one says nothing about tools then.
  const born = Date.now(), bagUnknown = () => Date.now() - born < 3000 && !pack.stacks(bot).length;
  async function needTool() {
    if (bagUnknown()) { toolLess = null; return void await rest(200); }
    const b = toolLess; toolLess = null;
    const asked = memory.toolFor ||= new Map(), lately = Date.now() - (asked.get(b.name)?.at || 0) < 30 * MINUTE;
    if (homeSet() && tools.missing(target).length && !lately) { asked.set(b.name, { at: Date.now(), block: b }); askTrip(`needs a better tool for ${pretty(b.name)}`); return; }
    // No better tool to be had. All blocks of that kind stay where they are for a while, not one after the other.
    const known = unfit.get(b.name) > Date.now();
    unfit.set(b.name, Date.now() + 30 * MINUTE); scout.giveUp(b.position);
    if (tools.canWork(target)) { if (!known) say(`skipping ${pretty(b.name)}: that takes a ${tools.simplest(b)}`, "alert"); return; }
    await noToolAtAll();
  }
  // Nothing it was sent for can be had with what it carries. Whoever asked hears so at once and can
  // see to the tool. The bot's own job says so now and then and looks around meanwhile.
  async function noToolAtAll() {
    if (bagUnknown()) return void await rest(200);
    const b = target.blocks.map(n => bot.registry.blocksByName[n]).find(x => x?.harvestTools), tool = b ? tools.simplest(b) : "better tool";
    if (batch) throw new JobOver(`it needs a ${tool} for ${pretty(goal?.item)}`);
    if (Date.now() - toolTold > 5 * MINUTE) { toolTold = Date.now(); say(`it needs a ${tool} for this job; give it one`, "alert"); }
    setStatus("waiting", `for a ${tool}`); await rest(5000);
  }

  async function mine() {
    if (loot.due(false, roomFor)) await collect();
    await scout.refresh();
    toolLess = null;
    const list = scout.candidates(16, worthMining);
    if (errand && nether.pool.ready()) {
      const s = await nether.pool.find();
      if (s && !(list[0] && between(list[0], bot.entity.position) < between(s.edge, bot.entity.position))) { setStatus("working", "making obsidian from lava"); lastSpot = bot.entity.position.clone(); await nether.pool.work(s, nether.OBSIDIAN); return; }
    }
    const now = list.find(p => { const b = terrain.at(p); return b && digger.inReach(p) && !digger.overDrop(p) && !terrain.bringsDown(p) && (inSight(b) || touching(p)); });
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
  async function collect() { setStatus("working", "picking up drops"); await calm(); await loot.collect({ room: roomFor, mayDig: mayEdit, fallFrom: terrain.fallFrom }); }

  // ---- Interruptions ----
  async function unstick(why) {
    // Standing in lava isn't a matter of being stuck: anything slower than getting out is cut short by the danger itself.
    if (cfg.avoidDanger && escape.touchesLava()) return handle(new Interrupt("danger", "lava"));
    state.unsticks = (state.unsticks || 0) + 1; state.phase = "unstick"; setStatus("stuck", why);
    say(`stuck (${why}) at ${showPos(bot.entity.position)}; getting it out`, "alert");
    try {
      await run.during("unstick", async () => {
        // Out of the water first: standing still for a teleport, it would sink.
        if (escape.inLiquid() && await escape.toLand() && cfg.where !== "rtp") return void scout.reset();
        const land = async () => (escape.inLiquid() ? escape.toLand() : terrain.onTree() ? escape.offTree(Date.now()) : wander(10));
        const teleport = () => trips.random();
        const home = async () => cfg.homeMethod === "command" && !!cfg.homeCommand && await trips.home();
        const inside = async () => { heading++; return mayEdit() && await burrow.along(HEADINGS[heading % 4], 12) !== "blocked"; };   // through the rock instead
        const steps = hops() ? [teleport, land] : site ? [land, home, teleport] : nether.here() && state.unsticks % 4 ? [inside, land] : [land, teleport];
        for (const s of steps) if (await s()) { scout.reset(); if ((s === teleport || s === home) && !hops()) atWork = false; return; }
        await run.pause(15000);
      });
    } finally { state.phase = "work"; }
  }
  const BIG_HAUL = 256, haul = () => pack.countOf(bot, i => rules().wanted.has(i.name));
  // Too hungry to heal, and nothing on board to eat: no waiting brings that health back.
  const starving = () => (bot.food ?? 20) < 18 && !pack.pickFood(bot, { lowHealth: true });
  let starvingTold = 0, weakTold = 0;
  // A trip home helps when there is a storage with food, once in ten minutes. Otherwise a request ends
  // here: whoever asked can see to the food. Not when it was sent for something to eat.
  function starved() {
    if (homeSet() && base.hasStorage() && !bot.torikAlone?.() && !(memory.hungryTrip > Date.now() - 10 * MINUTE)) { memory.hungryTrip = Date.now(); askTrip("too hungry to heal, with nothing to eat", { flee: true }); return true; }
    if (batch && !batch.goals.some(g => bot.registry.foodsByName?.[g.item])) throw new JobOver(`it is starving (health ${Math.round(bot.health)}, hunger ${bot.food}) and has nothing to eat`);
    if (Date.now() - starvingTold > 5 * MINUTE) { starvingTold = Date.now(); say(`it is too hungry to heal (hunger ${bot.food}) and has nothing to eat; give it food`, "alert"); }
    return false;
  }
  async function emergency() {
    state.emergencies++; state.phase = "emergency"; setStatus("emergency", `health ${Math.round(bot.health)}`);
    if (Date.now() - weakTold > 30000) { weakTold = Date.now(); say(`health is down to ${Math.round(bot.health)}`, "alert"); }
    try {
      await run.during("home", async () => {
        const from = bot.entity.position.clone();
        if (starving() && starved()) return;
        if (cfg.emergencyCommand) { await trips.still(cfg.emergencyCommand, 5000 + cfg.teleportWaitSeconds * 1000); run.check(); }
        const well = await base.recover(cfg.regainSeconds);
        if (between(from, bot.entity.position) > 32) atWork = false;
        if (!well) askTrip("health didn't recover", { flee: true });
        // With a good load on board, a second close call is not worth the risk.
        else if (!batch && homeSet() && cfg.whenFull === "home" && haul() >= BIG_HAUL) askTrip(`a close call with ${haul()} items on board`, { flee: true });
      });
    } finally { state.phase = "work"; }
  }
  // Get away from a danger. When the same one keeps coming back while the bot hardly moves,
  // escaping doesn't work here, and something else has to.
  const weak = () => (bot.health ?? 20) < cfg.healthThreshold;
  let peril = { at: null, times: 0, last: 0, since: 0 };
  async function getAway(kind) {
    const here = bot.entity.position.clone(), t = Date.now();
    if (!peril.at || between(peril.at, here) > 6 || t - peril.last > 20000) peril = { at: here, times: 0, last: t, since: t };
    peril.times++; peril.last = t;
    let moved = false;
    // Coming up for air works or it doesn't, and escape knows. Diving again soon after is no reason to teleport.
    if (peril.times > (weak() ? 2 : 3) && kind !== "drowning") moved = await lastResort(kind);
    if (!moved) moved = await escape.from(kind);
    peril.last = Date.now();
    if (!moved) return;
    // Teleported: that is a new place to work at, if it works by random teleport anyway.
    peril.at = null; lastYield = Date.now(); place.arrived(); scout?.reset();
    atWork = cfg.where === "rtp" && moved !== "home" && !escape.lavaNear();
  }
  async function lastResort(kind) {
    const deadly = /^(lava|fire|burning|drowning)$/.test(kind);
    if (!deadly && peril.times < 8 && !weak()) { guard.mute(kind, 10000); return false; }   // a mob it can't get away from: work on, Combat may deal with it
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
    if (why.kind === "tool") { toolLess = why.block; return needTool(); }
    if (heldByOther(bot) && why.kind !== "dead") why = { kind: "held" };
    if (why.kind === "air") why = { kind: "danger", message: "drowning" };
    if (why.kind === "danger") {
      state.escapes++; place.trouble();
      // The way to this block led into danger. Lava, fire or water: not that one again.
      if (aim) { if (/^(lava|fire|burning|drowning)$/.test(why.message)) { scout?.giveUp(aim); place.trouble(); } else failed(aim, why.message); }
 state.phase = "escape"; setStatus("danger", why.message);
      log("info", `danger: ${why.message}`);
      try { await run.during("escape", () => getAway(why.message)); } finally { if (why.message === "mobs") guard.settle(); state.phase = "work"; state.danger = null; aim = null; }
    } else if (why.kind === "buried") {
      state.escapes++; place.trouble(); log("info", `danger: ${why.message}`);
      state.phase = "escape"; setStatus("danger", why.message);
      try {
        await run.during("digout", async () => {
          if (await escape.digOut()) return;
          say(`${why.message} at ${showPos(bot.entity.position)} and can't get out; using ${cfg.rtpCommand}`, "alert");
          if (await trips.random({ quick: true })) { scout?.reset(); atWork = cfg.where === "rtp"; place.arrived(); }
        });
      } finally { state.phase = "work"; state.danger = null; aim = null; }
    } else if (why.kind === "yield" || why.kind === "held") {
      // Combat came to get it out of the water: not down to that block again.
      if (why.kind === "held" && aim && (bot.oxygenLevel ?? 20) <= 14) { scout?.giveUp(aim); place.trouble(); aim = null; }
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
    if (errand && nether.enough()) { setErrand(false); atWork = false; }
    await cameBack();
    if (startSpot === null && !over()) startSpot = bot.entity.position.clone();
    loot.remember();
    if (batch && !goal) { state.finishing = batch.finishing = true; if (!trip) { if (!homeSet()) { if (await staysOver()) return; for (const g of batch.goals) if (!g.done) { g.done = true; env.onDelivered(g); } return finish("done"); } askTrip("the request is done", { soon: false }); } }
    const deferred = trip && trip.notBefore > Date.now();
    if (trip && !deferred) { await goHome(); if (batch && batch.goals.every(g => g.done)) finish("done"); else if (batch) batch.finishing = state.finishing = !batch.goals.some(g => g.got < g.count); return; }
    if (deferred && (batch?.finishing || isFull() || base.nearHome())) { setStatus("waiting", `to go home again (${trip.reason})`); await rest(Math.min(5000, trip.notBefore - Date.now())); return; }
    if (batch && batch.deadline && Date.now() > batch.deadline) {
      if (!batch.late) { batch.late = true; say(`the request took more than ${Math.round(batch.timeoutMs / MINUTE)} minutes; taking home what there is`, "alert"); if (homeSet()) { askTrip("the request ran out of time"); return; } }
      if (await staysOver()) return;
      throw new JobOver(`gave up after ${Math.round(batch.timeoutMs / MINUTE)} minutes`);
    }
    if (!trip && memory.unload?.notBefore && Date.now() > memory.unload.notBefore) { delete memory.unload.notBefore; askTrip("unloading the haul"); return; }
    if (!batch && cfg.dumpBeforeSwitch && !trip && !memory.unload?.notBefore) { if (base.carried()) { askTrip("taking the earlier haul home first"); return; } store.clearSwitch(id); delete cfg.dumpBeforeSwitch; delete cfg.protect; rulesCache = null; }
    if ((bot.health ?? 20) < cfg.healthThreshold) return emergency();
    if (!batch && cfg.quantity > 0 && state.total >= cfg.quantity) return reachedQuantity();
    // Freshly out: junk that came along from the last place goes first.
    const fresh = atWork && justOut; if (fresh) justOut = false;
    if (!(await dropJunk(fresh)) && atWork) await claimSlots();
    // Full of junk after a login or a trip home: that can go once it is at work, so no trip for it.
    const junkFirst = () => !atWork && mayToss() && ofClass("junk").length > 0;
    if (isFull() && !junkFirst()) { if (await full()) return; }
    // Whatever the reason: no empty slot and nothing gained for minutes means the bag is the trouble.
    // After a minute it is worth a look whether split stacks take up the room.
    if (pack.freeSlots(bot) || !atWork) gainedAt = Date.now();
    else if (!trip && Date.now() - gainedAt > MINUTE && Date.now() - lastMerge > MINUTE && (lastMerge = Date.now(), await handling.mergeStacks(run.check))) return;
    else if (!trip && Date.now() - gainedAt > 3 * MINUTE) { gainedAt = Date.now(); log("info", `no empty slot and nothing picked up for minutes (${pack.describe(bot)})`); if (await full(true)) return; }
    if (!batch && !errand && cfg.homeAfter > 0 && !trip && pack.countOf(bot, i => rules().wanted.has(i.name)) >= cfg.homeAfter && Date.now() > (memory.unload?.notBefore || 0)) { askTrip(`carrying ${cfg.homeAfter} or more`); return; }
    if (!others.autoeat() && (bot.food ?? 20) <= cfg.eatAt) {
      if (!(await base.eatOne(false)) && bot.food <= 6 && homeSet() && !(memory.hungryTrip > Date.now() - 10 * MINUTE)) { memory.hungryTrip = Date.now(); askTrip("out of food"); return; }
    }
    if (!toolsChecked && bagUnknown() && (!tools.canWork(target) || (homeSet() && base.hasStorage() && tools.missing(target).length))) return void await rest(200);
    if (!toolsChecked) {
      toolsChecked = true;
      if (homeSet() && base.hasStorage() && tools.missing(target).length && !(memory.toolTrip > Date.now() - 5 * MINUTE)) { memory.toolTrip = Date.now(); askTrip("fetching tools before starting"); return; }
      if (batch && !tools.canWork(target) && !(homeSet() && base.hasStorage())) return noToolAtAll();
    }
    if (batch && target.world === NETHER && cfg.nether === false && !nether.here()) throw new JobOver(`${pretty(goal?.item)} is only found in the Nether`);
    if (netherBound() && !errand && !nether.here() && homeSet() && !bot.torikAlone?.() && !nether.way() && !nether.kit() && !(memory.kitTrip > Date.now() - 15 * MINUTE)) { memory.kitTrip = Date.now(); askTrip("fetching what a portal to the Nether takes"); return; }
    if (terrain.onTree() && !target.trees && !(treeSince && !atWork && Date.now() - treeSince > MINUTE)) {
      if (!treeSince) treeSince = Date.now();
      setStatus("travelling", "getting down from a tree");
      if (!(await escape.offTree(treeSince))) await run.pause(1000);
      else treeSince = 0;
      return;
    }
    if (!terrain.onTree()) treeSince = 0;
    if (!atWork || misplaced()) return goToWork();
    if (over() && (place.poor() || Date.now() - lastYield > 10 * MINUTE)) { log("info", "not much here; going on to another part of the Nether"); place.left(); place.arrived(); lastYield = Date.now(); heading++; scout.reset(); await moveOn(48); return; }
    if (hops()) {
      if (Date.now() - lastYield > 10 * MINUTE) { log("info", "ten minutes without mining anything; teleporting on"); atWork = false; return; }
      if (place.poor()) { place.left(); log("info", "this is a poor place, more trouble than blocks; teleporting on"); atWork = false; return; }
      if (Date.now() - oceanAt > 5000 && (escape.inLiquid() || Math.abs(bot.entity.position.y - 63) < 8)) { oceanAt = Date.now(); if (terrain.waterShare() >= 0.6) return leaveOcean(); }
    }
    if (site) return digBox();
    await mine();
  }
  // Nobody brings it home, and no command gets it out of the Nether: then it leaves on foot before the request ends. True while it still tries.
  let stays = 0;
  async function staysOver() { return nether.here() && !nether.canHome() && ++stays <= 5 && !(await nether.leave()); }
  async function full(stale = false) {
    const still = () => stale ? pack.freeSlots(bot) === 0 : isFull();
    if (await handling.mergeStacks(run.check) && !still()) return false;
    if (await dropJunk(true) && !still()) return true;
    // Junk it can't get rid of here must not end the outing, unless there is a fair haul on board: the same bag would come back from home.
    // Another place usually has room to throw it. Only when none has, it goes into the chest.
    if (still() && mayToss() && !base.nearHome() && ofClass("junk").length >= 3 && ofClass("haul").length < 18) {
      memory.junkStuck = (memory.junkStuck || 0) + 1;
      if (memory.junkStuck <= 4) {
        log("info", `the bag is full of junk and there is no way to throw it away here (${pack.describe(bot)}); trying another place`);
        // A few blocks on there is often a side that can be opened. After that, somewhere else altogether.
        const from = bot.entity.position.clone();
        if (memory.junkStuck % 2) { try { await burrow.along(HEADINGS[heading++ % 4], 8); } catch (e) { run.rethrow(e); } }
        if (between(from, bot.entity.position) >= 3) return true;
        if (hops()) { atWork = false; lastSpot = null; } else await wander(16);
        return true;
      }
      memory.junkHome = true;
      say("couldn't throw its junk away in several places; this once it goes into the chest", "alert");
    }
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
        else if (e.needsTool) trouble = { kind: "tool", block: e.needsTool };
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
    state, run, base, batch, bot, box: site?.box || null,
    get ended() { return ended; },
    start() { ended = loop().catch(e => log("warn", `the job ended: ${e.message}`)).finally(cleanUp); return ended; },
    async stop() { if (!finished) { finished = true; setStatus("stopped"); } run.signal("stop"); legs.halt(); if (trip) { answer(trip, { ok: false, message: "the job was stopped" }); trip = null; } await Promise.race([ended, sleep(10000)]); },
    requestTrip(reason, waiter) { askTrip(reason, { waiter }); run.signal("trip"); },
    goalsChanged() { rulesCache = null; bonusAt = null; },
    view() {
      return { status: state.status, detail: state.detail, phase: state.phase, gathered: state.gathered, total: state.total, mined: state.mined, homeTrips: state.homeTrips,
        emergencies: state.emergencies, escapes: state.escapes, tossed: state.tossed, ...(state.unsticks ? { unsticks: state.unsticks } : {}), ...(state.finishing ? { finishing: true } : {}), ...(netherBound() && (errand || !nether.here()) ? { away: true } : {}),   // away: on its way to the Nether, which takes a while
        since: state.since, blocks: state.blocks, position: bot.entity?.position ? showPos(bot.entity.position) : null, ...(lastSpot ? { lastSpot: { x: Math.floor(lastSpot.x), y: Math.floor(lastSpot.y), z: Math.floor(lastSpot.z) } } : {}),
        ...(site ? { box: { id: site.box.id, ...site.report() } } : {}), health: bot.health ?? 0, food: bot.food ?? 0, freeSlots: bot.inventory ? pack.freeSlots(bot) : null, danger: state.danger, ghostsAvoided: state.ghosts };
    }
  };
  function cleanUp() {
    if (trip) { answer(trip, { ok: false, message: "the job ended" }); trip = null; }
    box?.leave(); guard.stop(); foes.stop(); loot.stop(); scout?.stop(); legs.restore(); bot.removeListener("death", onDeath);
    try { undoDigTime?.(); } catch {}
  }
}
module.exports = { createJob };
