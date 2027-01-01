// One guard per bot connection. It decides which features run now (the bot's own options, the
// safe zone at home, what other plugins force), gives them their turn on the game tick, and
// passes on what the server says. A bot with everything off has no work on the tick at all.
const { Vec3 } = require("vec3");
const lib = require("./core-lib");
const creatures = require("./creatures");
const { createNearby } = require("./nearby");
const { createHands, sleep } = require("./hands");
const { createHold, Preempted } = require("./hold");
const { createJobs } = require("./jobs");
const { createTotem, createArmor } = require("./wearing");
const { createFlee } = require("./flee");
const BEAT_MS = 500, SNAPSHOT_BEATS = 4, GEAR_BEATS = 30;
const PAUSED_AT_HOME = { escapePlayers: false, killAura: false, auraDefend: false, flight: false };
const ALL_PAUSED = { ...PAUSED_AT_HOME, autoTotem: false, autoArmor: false, autoEat: false };
// NoFall never rests, but the bucket would pour water in the base: near home only the packet counts.
const noFallAtHome = o => o.noFallMode === "both" ? { noFallMode: "packet" } : o.noFallMode === "bucket" ? { noFall: false } : null;
const STEP_MS = 10000, TOTEM_USED = 35;

function createGuard({ bot, id, name, world }) {
  const { ctx, saved, homes, overrides, who, watch, claims } = world;
  // A bot of a storage of its own (core rc.121) sees that one, never the main storage.
  const storages = () => world.shared().storages, shared = () => storages()?.shared(id) || world.shared();
  const guard = { bot, id, name, saved, overrides, who, watch, shared, get db() { return storages()?.db(id) || ctx.db; }, goals: ctx.bot.goals, closed: false, moves: 0 };
  const tag = `[${name || `bot ${id}`}] `;
  guard.log = (level, text) => { try { ctx.log(level, tag + text); } catch {} };
  guard.tell = (text, kind = "alert") => { try { ctx.bots.notify(id, text, kind); } catch {} };
  guard.gathers = () => !!world.gathers(id);
  guard.isStorageBot = () => { try { return ctx.bots.isStorageBot ? ctx.bots.isStorageBot(id) : ctx.bots.storageBotId?.() === id; } catch { return false; } };
  guard.taskRunning = () => guard.isStorageBot() && !!ctx.tasks?.busy?.(id);
  guard.eating = () => { try { return !!shared().autoeat?.isEating?.(id); } catch { return false; } };

  // ---- time and movement ----
  // A pause that ends early when the connection does.
  guard.nap = async ms => { for (const end = Date.now() + ms; !guard.closed && !hold.ended();) { const left = end - Date.now(); if (left <= 0) return; await sleep(Math.min(left, 1000)); } };
  guard.limited = (promise, ms, what) => { let t; return Promise.race([promise, new Promise((_, no) => { t = setTimeout(() => no(new Error(`${what} took over ${Math.round(ms / 1000)} s`)), ms); })]).finally(() => clearTimeout(t)); };
  guard.inTime = promise => { let t; return Promise.race([promise, new Promise((_, no) => { t = setTimeout(() => no(new Error("took over 10 s")), STEP_MS); })]).finally(() => clearTimeout(t)); };
  guard.stopMoving = () => { try { bot.pathfinder?.setGoal(null); } catch {} try { bot.clearControlStates?.(); } catch {} };
  // Walks here never dig, tower or place anything: they happen in the base.
  // careful: for running from something. No long drops, and as far from an edge as it can.
  const open = (x, y, z) => { const b = bot.blockAt(new Vec3(x, y, z), false); return !!b && b.boundingBox === "empty" && !/water|bubble_column|kelp|seagrass/.test(b.name); };
  const drop = (x, y, z) => { for (let d = 0; d <= 4; d++) if (!open(x, y - d, z)) return false; return true; };   // lava counts: it's open too
  function edgeAt(p) { for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) if ((x || z) && drop(p.x + x, p.y, p.z + z)) return true; return false; }
  function atEdge() { const p = bot.entity.position.floored(); for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) if (drop(p.x + x, p.y, p.z + z)) return true; return false; }
  function harmless(run, careful = false) {
    const pf = bot.pathfinder, before = pf?.movements;
    if (!before) return run();
    let m = null;
    try { m = new before.constructor(bot); m.canDig = false; m.allow1by1towers = false; m.scafoldingBlocks = []; m.allowParkour = false; m.canOpenDoors = before.canOpenDoors; if (careful) wary(m); if (before.exclusionAreasStep) m.exclusionAreasStep = [...m.exclusionAreasStep || [], ...before.exclusionAreasStep]; if (before.__torikZones) m.__torikZones = true; pf.setMovements(m); } catch { m = null; }
    return Promise.resolve().then(run).finally(() => { if (m) { try { pf.setMovements(before); } catch {} } });
  }
  function wary(m) {
    const known = new Map(), at = p => { const k = `${p.x},${p.y},${p.z}`; let e = known.get(k); if (e === undefined) known.set(k, e = edgeAt(p)); return e; };
    m.maxDropDown = 3; m.infiniteLiquidDropdownDistance = false;
    if (atEdge()) m.allowSprinting = false;
    m.exclusionAreasStep = [...m.exclusionAreasStep || [], b => b?.position && at(b.position) ? 12 : 0];
  }
  guard.walk = (goal, what, ms) => harmless(() => lib("hands").walker(bot)(goal, what, ms));
  guard.runFrom = async (from, blocks, ms, stop) => {
    // The pathfinder's own "away from all of these" goal gives every place the same worth, so a search
    // that isn't done at once ended with no way at all, and the bot stood where it was (2.2.0).
    const spots = from.map(e => e.position.clone()), away = n => Math.min(...spots.map(p => Math.hypot(p.x - n.x - 0.5, p.y - n.y, p.z - n.z - 0.5)));
    const goal = Object.assign(new guard.goals.Goal(), { heuristic: n => Math.max(0, blocks - away(n)), isEnd: n => away(n) >= blocks, hasChanged: () => false, isValid: () => true });
    await harmless(async () => {
      const end = Date.now() + ms, over = () => Date.now() >= end || stop() || !bot.entity;
      for (let tries = 0; tries < 6 && !over() && !goal.isEnd(bot.entity.position.floored()); tries++) {
        let done = false;
        bot.pathfinder.goto(goal).catch(() => {}).finally(() => { done = true; });
        while (!done && !over()) await sleep(100);
        await sleep(50);
      }
      if (!hold.ended()) guard.stopMoving();
    }, true);
  };

  // ---- where home is ----
  let spawnedAt = 0, wasNear = false, near = null, options = null, basis = [], told = false;
  // Just after a respawn the position is 0,0 until the real one arrives.
  // While the server has it in an empty waiting world (core rc.157), where it is says nothing either.
  guard.nowhere = () => { if (bot.torikWaiting) return true; const p = bot.entity?.position; return !p || (Math.abs(p.x) < 3 && Math.abs(p.z) < 3 && Date.now() - spawnedAt < 10000); };
  // A bot can have a home of its own, at a build it works on, say.
  const ownHome = () => { try { return lib("home").ownHome(bot); } catch { return null; } };
  const elsewhere = h => !!h?.dimension && h.dimension !== String(bot.game?.dimension || "").replace("minecraft:", "");
  guard.home = () => ownHome() || homes.of(id);
  // Within the home distance, whatever "Safe at home" says.
  guard.nearHome = () => {
    if (guard.nowhere()) return wasNear;
    const home = guard.home();
    return wasNear = !!home && !elsewhere(home) && homes.away(home, bot.entity.position) <= saved.options(id).homeRadius;
  };
  guard.goHome = async tries => {
    const o = guard.options;
    for (let i = 0; i < tries; i++) {
      guard.check();
      if (guard.nearHome()) return true;
      await lib("teleport").homeStill(bot, { own: true, homeCommand: o.traceReturnCommand || "/home", rtpCommand: o.fleeCommand, waitMs: 25000, interrupted: () => { try { guard.check(); return !bot.entity; } catch { return true; } }, arrived: () => guard.nearHome(), say: t => guard.log("info", `Gear: ${t}`) });
      if (guard.nearHome()) return true;
      guard.check(); await guard.nap(5000);
    }
    return guard.nearHome();
  };

  // ---- the options in force ----
  // Worked out again only when the saved options, the zone or an override changed.
  // Endermen come back by teleport and can be far too strong. Only a mob farm hits them, a bodyguard once one
  // attacks, or Kill Aura on neutral mobs with a bot that neither gathers nor builds nor has a home out at a build.
  const FARMS = guard.FARMS = ["mobfarm", "xpfarm", "base-kit", "enderman-lure"];
  const spares = own => !overrides.owners(id).some(o => o === "bodyguard" || FARMS.includes(o)) && (!own.auraNeutral || world.gathers(id) || !!ownHome());
  guard.refresh = () => {
    const own = saved.options(id), forced = overrides.of(id), inside = own.homeSafe && !ownHome() && guard.nearHome(), sparesEndermen = spares(own);   // a build out in the wild isn't a safe base
    if (options && basis[0] === own && basis[1] === forced && basis[2] === inside && basis[3] === sparesEndermen) return options;
    const crossed = near !== null && near !== inside && basis[0]?.homeSafe === own.homeSafe;
    basis = [own, forced, inside, sparesEndermen]; near = inside;
    options = { ...own, ...(inside ? { ...(own.homeAll ? ALL_PAUSED : PAUSED_AT_HOME), ...noFallAtHome(own) } : null), ...forced, sparesEndermen };
    if (crossed) say(inside ? `Combat: Within ${own.homeRadius} blocks of home: ${own.homeAll ? "everything that fights or flies is paused, Auto Armor and Auto Totem too" : "Player escape, Kill Aura, Defend and Flight paused"}` : ownHome() ? "Combat: This bot's home is out at a build, so its safety features stay on there too" : `Combat: More than ${own.homeRadius} blocks from home: safety features back on`);
    if (!told && world.gathers(id) && (own.noFall || own.killAura)) {
      told = true;
      guard.log("info", `Combat: This bot gathers or builds, so it has ${[["noFall", "NoFall"], ["killAura", "Kill Aura"], ["autoArmor", "Auto Armor"], ["autoTotem", "Auto Totem"]].filter(([k]) => own[k]).map(([, t]) => t).join(", ")}. Change it on the Combat & safety page`);
    }
    choose();
    return options;
  };
  // In the safe zone at home, where everything that fights rests.
  guard.atBase = () => { guard.refresh(); return !!near; };
  // Near any base, whatever the options say and also for a bot that lives elsewhere: nothing is dug there.
  guard.mayNotDig = () => { const p = bot.entity?.position; return !p || guard.nowhere() || homes.bases(id).some(h => homes.away(h, p) <= saved.options(id).homeRadius); };
  const say = text => { guard.tell(text, "info"); guard.log("info", text); };
  Object.defineProperty(guard, "options", { get: () => options || guard.refresh() });

  // ---- parts ----
  const hold = guard.hold = createHold({ bot, log: guard.log, tell: guard.tell, stopMoving: guard.stopMoving, hiding: () => guard.hide?.hiding(), steers: () => !!guard.rescue?.steers() });
  guard.check = () => { if (guard.closed) throw new Preempted(); hold.check(); };
  guard.jobs = createJobs({ id, hold, log: guard.log, shared });
  guard.hands = createHands(bot, hold.anyway);
  guard.mobs = createNearby(bot);
  // Mobs that look like players and have hit this bot, for a minute.
  const pretenders = new Map(), PRETEND_MS = 60000;
  guard.pretends = e => creatures.pretender(bot, e, who);
  guard.pretenders = radius => { const t = Date.now(), out = []; for (const [e, at] of pretenders) { if (t - at > PRETEND_MS || e.isValid === false || bot.entities[e.id] !== e) { pretenders.delete(e); continue; } const d = e.position?.distanceTo(bot.entity.position); if (d <= radius) out.push({ entity: e, distance: d }); } return out.sort((a, b) => a.distance - b.distance); };
  guard.people = createNearby(bot, { wanted: e => e.type === "player" });
  guard.escape = require("./escape")(guard);
  guard.flight = require("./flight")(guard);
  guard.falls = require("./falls")(guard);
  guard.totem = createTotem(guard);
  guard.armor = createArmor(guard);
  guard.aura = require("./aura")(guard);
  guard.hide = require("./hide")(guard);
  guard.flee = createFlee(guard);
  guard.gear = require("./gear")(guard, claims);
  guard.rescue = require("./rescue")(guard);

  // ---- the tick ----
  const features = [guard.escape, guard.flight, guard.falls, guard.totem, guard.armor, guard.aura, guard.rescue].map(f => ({ f, next: 0, complained: 0 }));
  let active = [], ticks = 0, soonest = 0, listening = false;
  function choose() {
    const now = guard.closed || !ready ? [] : features.filter(x => x.f.on(options));
    for (const x of active) if (!now.includes(x)) safely(x, () => x.f.stop?.());
    for (const x of now) if (!active.includes(x)) x.next = 0;
    active = now; soonest = 0;
    if (active.length && !listening) { listening = true; bot.on("physicsTick", pulse); }
    if (!active.length && listening) { listening = false; bot.removeListener("physicsTick", pulse); }
  }
  function safely(x, run) {
    try { return run(); }
    catch (e) { if (Date.now() - x.complained > 60000) { x.complained = Date.now(); guard.log("warn", `${x.f.label}: ${e.message}`); } return 20; }
  }
  function pulse() {
    if (bot.torikWaiting) return;
    if (++ticks < soonest || !(bot.health > 0) || !bot.entity) return;
    soonest = Infinity;
    for (const x of active) {
      if (ticks >= x.next) x.next = ticks + Math.max(1, safely(x, () => x.f.run(options)) || 1);
      if (x.next < soonest) soonest = x.next;
    }
  }

  // ---- what the server says ----
  const heard = [];
  // No listener may throw into Mineflayer: that would take the app down.
  function on(emitter, event, fn) {
    const f = (...a) => { try { fn(...a); } catch (e) { guard.log("warn", `Combat: ${event}: ${e.message}`); } };
    emitter.on(event, f); heard.push([emitter, event, f]);
  }
  let ready = false, died = false, beats = 0, last = null, beatTimer = null;
  function firstSpawn() {
    ready = true;
    hold.gate();
    if (bot.inventory?.on) on(bot.inventory, "updateSlot", () => { guard.moves++; });
    beatTimer = setInterval(beat, BEAT_MS); beatTimer.unref?.();
    options = null; guard.refresh();
    if (guard.hide.active()) guard.hide.resume();
    // Whatever was going on when the connection ended goes on a moment later.
    setTimeout(() => { if (guard.closed) return; try { guard.flee.resume(); guard.gear.resume(); } catch (e) { guard.log("warn", `Combat: ${e.message}`); } }, 5000).unref?.();
  }
  function beat() {
    if (guard.closed || bot.torikWaiting) return;
    try {
      guard.refresh();
      if (++beats % SNAPSHOT_BEATS === 0) guard.gear.snapshot();
      guard.flee.check();
      if (beats % GEAR_BEATS === 0) guard.gear.tick();
    } catch (e) { guard.log("warn", `Combat: ${e.message}`); }
  }
  on(bot, "spawn", () => {
    spawnedAt = Date.now();
    if (!ready) firstSpawn();
    if (died) { died = false; guard.gear.onSpawn(); }
  });
  on(bot, "death", () => { died = true; guard.rescue.died(); guard.hide.died(); guard.gear.onDeath(guard.flee.onDeath()); });
  on(bot, "health", () => { guard.flee.onHealth(ready); if (ready) guard.rescue.onHealth(); });
  on(bot, "forcedMove", () => {
    const p = bot.entity?.position; if (!p) return;
    if (last && Math.hypot(p.x - last.x, p.y - last.y, p.z - last.z) > 32) { homes.forget(id); guard.mobs.stale(); guard.people.stale(); }
    last = { x: p.x, y: p.y, z: p.z };
    if (ready) guard.refresh();
  });
  on(bot, "messagestr", (text, position) => { guard.hide.onLine(text, position); guard.gear.onLine(text); });
  on(bot, "entityHurt", (entity, by) => { if (entity === bot.entity) { creatures.attacked(by); if (by && guard.pretends(by)) pretenders.set(by, Date.now()); } guard.flee.onHurt(entity, by); if (ready) guard.rescue.onHurt(entity, by); });
  on(bot, "entityDead", e => guard.aura.died(e));
  on(bot, "entitySpawn", e => { guard.mobs.seen(e); guard.people.seen(e); });
  on(bot, "entityUpdate", e => { creatures.forget(e); if (!e?.type) return; guard.mobs.seen(e); });
  on(bot, "entityEquip", creatures.forget);
  on(bot, "entityGone", e => { guard.mobs.gone(e); guard.people.gone(e); guard.aura.gone(e); });
  if (bot._client?.on) { on(bot._client, "registry_data", p => guard.rescue.onRegistry(p)); on(bot._client, "damage_event", p => { if (ready) guard.rescue.onDamage(p); }); }
  if (bot._client?.on) on(bot._client, "entity_status", p => { if (p?.entityStatus === TOTEM_USED && bot.entity && p.entityId === bot.entity.id) guard.totem.popped(); });

  guard.close = () => {
    if (guard.closed) return;
    guard.closed = true; clearInterval(beatTimer);
    choose();
    guard.gear.stop();
    hold.stop();
    for (const [emitter, event, f] of heard) emitter.removeListener(event, f);
  };

  // ---- for the page and other plugins ----
  guard.live = () => {
    const p = bot.entity?.position;
    if (!p) return null;
    const t = guard.flight.target(), text = v => `${Math.floor(v.x)}, ${Math.floor(v.y)}, ${Math.floor(v.z)}`, a = guard.aura, chasing = a.chasing();
    return { health: bot.health, food: bot.food, position: text(p), totems: guard.totem.count(), offhand: guard.hands.slots()[45]?.name || null,
      fighting: a.isFighting(), chasing: chasing ? creatures.label(bot, chasing) : null, aura: options?.killAura ? a.text : "Kill Aura is off", lastTarget: a.lastTarget, hits: a.hits, kills: a.kills,
      escapes: guard.escape.count, lastStranger: guard.escape.last, armorSwaps: guard.armor.swaps, armorError: guard.armor.error, totemError: guard.totem.error, totemsUsed: guard.totem.used,
      falls: guard.falls.saved, flying: !!options?.flight, flyingTo: t ? text(t) : null, eating: guard.eating(), eaten: 0, lastFood: null, defending: !!chasing, rescuing: guard.rescue.active(), rescues: guard.rescue.count, lastRescue: guard.rescue.last };
  };
  return guard;
}
module.exports = { createGuard };
