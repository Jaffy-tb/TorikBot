"use strict";
// Flying where the server allows it (2026-12-29). Two uses:
//   - to save a bot's life: a fall into the void, lava or a fall that would kill it (Vanilla and Fast);
//   - to get around, beside walking (Fast only): a longer walk becomes a flight when a way through the air is found.
// Flying is an extra. Every walk works without it, a flight that ends early goes on as a walk, and a
// bot lands only where it can walk off again. permit.js says whether a bot may fly, pilot.js flies,
// plan.js finds the way, and the rest is here: the pathfinder's goto, the test, and what plugins use:
//   TorikBotShared.flight.can(bot)               may it fly now?
//   TorikBotShared.flight.hover(bot, {x, y, z})  flies there and holds still: { ok, why, release() }
const { Vec3 } = require("vec3");
const permit = require("./permit");
const { createPilot } = require("./pilot");
const { plan, heuristic, isEnd, place, stats } = require("./plan");
const speed = require("../speed");
const { heldByOther } = require("../../shared/walk-limit");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const FAR = 16;                  // walks shorter than this stay walks
const HOME_FAR = 100;            // the test stays this far from a bot's home
const PULLS = 3, PULL_MS = 10 * 60000, REST_MS = 2 * 60000, SERVER_REST_MS = 60 * 60000;
const NOT_FOR_FLYING = /restart|clos(ed|ing)|shut|stopp|timed? ?out|reboot|maintenance|full|already|another location/i;
const err = (name, message) => Object.assign(new Error(message), { name });
const changed = () => err("GoalChanged", "The goal was changed before it could be completed!");
const stopped = () => err("PathStopped", "Path was stopped before it could be completed! Thus, the desired goal was not reached.");
const bots = new Map();          // bot -> its flight, for the bots online now
let testing = null;              // one bot tries it for all of them
let recentPulls = [], restUntil = 0;

function install(bot, { log = () => {}, tell = () => {}, goals = null, ready } = {}) {
  if (!bot || bots.has(bot)) return null;
  const set = () => { try { return setup(bot, { log, tell, goals, ready }); } catch (e) { log("warn", `Flying not set up: ${e.message}`); return null; } };
  if (bot.pathfinder) return set();
  bot.once("inject_allowed", () => set());
  return null;
}
// ready: is the bot logged in and in the world? Until then nothing flies and no fall counts.
function setup(bot, { log, tell, ready }) {
  const pf = bot.pathfinder; if (!pf || pf.__torikFlight || !bot._client?.on) return null;
  pf.__torikFlight = true;
  const real = { goto: pf.goto, setGoal: pf.setGoal, stop: pf.stop, isMoving: pf.isMoving };
  const combat = () => globalThis.TorikBotShared?.combat || null;
  let trip = null, waiting = null, restBot = 0, lastFlight = 0, hovering = null, lastHealth = 20;
  const pilot = createPilot(bot, { permit, log, tell, combat, ready, homeCommand: () => require("../../shared/home").homeCommand(), walker: { halt() { endTrip(changed()); try { real.setGoal.call(pf, null); } catch {} try { bot.clearControlStates(); } catch {} } } });
  const here = () => bot.entity.position;
  const stats_ = { flights: 0, blocks: 0 };

  // ---- pulled back or kicked ----
  pilot.onPull = how => {
    const now = Date.now(); restBot = now + REST_MS;
    if (testing?.bot === bot) return;
    recentPulls = recentPulls.filter(t => now - t < PULL_MS); recentPulls.push(now);
    if (recentPulls.length < PULLS) return;
    recentPulls = [];
    if (how === "plain") { permit.plainNo("pulled back while flying"); log("warn", "Flying: the server keeps pulling bots back; bots walk again on this server"); }
    else { restUntil = now + SERVER_REST_MS; log("warn", "Flying: the server keeps pulling bots back; bots walk for the next hour"); }
  };
  bot.on("kicked", reason => {
    const text = typeof reason === "string" ? reason : JSON.stringify(reason) || "";
    if (!pilot.flying && Date.now() - lastFlight > 3000) return;
    if (NOT_FOR_FLYING.test(text) && !/fl(y|ight)|float|hover/i.test(text)) return;
    if (pilot.how === "ability") { restUntil = Date.now() + 24 * SERVER_REST_MS; return; }
    permit.plainNo("kicked while flying", true);
    log("warn", "Flying: the server kicked a bot that flew; bots walk on this server from now on");
  });
  bot.on("physicsTick", () => { if (pilot.flying) lastFlight = Date.now(); });

  // ---- getting around ----
  const wants = () => speed.mode() === "fast" && !bot.torikHold && Date.now() > Math.max(restBot, restUntil) && !speed.status(bot.torikId ?? bot.username).careful;
  function worth(goal, min = FAR) {
    if (!goal || !wants() || !pilot.may() || !bot.entity) return false;
    const d = heuristic(goal, place(...cells(here())));
    return d >= min && d !== Infinity;
  }
  const noWalkOff = [];   // places that turned out to have no way off on foot
  const cells = p => [Math.floor(p.x), Math.floor(p.y + 1e-3), Math.floor(p.z)];
  function endTrip(e) { if (!trip) return; const t = trip; trip = null; t.error = e; pilot.hover(); if (pilot.flying) pilot.land().catch(() => {}); }
  const check = t => { if (t.error) throw t.error; if (pilot.over || !bot.entity) throw stopped(); };
  // From a place in the air's reach, can the bot walk away again? Only a search that has seen everything
  // there is to walk on and found no way says no: a roof, a ledge, a pillar.
  async function walksOff(at, to) {
    const m0 = pf.movements; if (!m0 || m0.canDig || typeof pf.getPathFromTo !== "function") return true;
    const { goals } = require("mineflayer-pathfinder"), route = bot.torikRoute, before = route ? route.search : undefined, t0 = Date.now();
    try {
      const m = Object.assign(Object.create(Object.getPrototypeOf(m0)), m0);
      const gen = pf.getPathFromTo(m, at, new goals.GoalNear(to.x, to.y, to.z, 1), { timeout: 1500, tickTimeout: 6, optimizePath: false });
      for (let s = gen.next(); !s.done; s = gen.next()) {
        const st = s.value?.result?.status;
        if (st === "success" || st === "timeout") return true;
        if (st === "noPath") return false;
        if (Date.now() - t0 > 2500) return true;
        await sleep(5);
      }
    } catch {} finally { if (route) route.search = before; }
    return true;
  }
  // Flies to where the goal is met, or as near as there is a point to. true: it flew. Then it stands on
  // solid ground, and the walk that follows does the rest.
  async function travel(goal, t, { min = FAR } = {}) {
    const way = pilot.may(), start = here().clone(), refused = noWalkOff.filter(r => Date.now() - r.at < 10 * 60000), had = refused.length; if (!way) return false;
    const over = way !== "plain";
    const refuse = (x, y, z) => refused.some(r => Math.abs(r.y - y) <= 1 && Math.hypot(r.x - x, r.z - z) < 6);
    const ask = (g, extra = {}) => plan({ air: pilot.air, from: here(), goal: g, over, rule: pilot.kept, refuse, stop: () => !!t.error || pilot.over, ...extra });
    const spot = p => ({ heuristic: n => n.distanceTo(p), isEnd: n => n.x === p.x && n.y === p.y && n.z === p.z });
    const begin = place(...cells(start));
    let flew = false, bumps = 0;
    for (let legs = 0; legs < 60; legs++) {
      check(t);
      const r = await ask(goal, { from: here() }); check(t);
      const near = r.end === "goal";
      if (!near && !(r.end === "closer" && r.edge && r.from - r.h >= min)) break;
      if (!flew) { if (!wants() || !bot.entity.onGround && !pilot.flying || !await pilot.takeoff(way)) return false; check(t); flew = true; stats_.flights++; }
      const end = r.points[r.points.length - 1], ok = near ? walksOff(end, start) : null, from = here().clone();
      const res = await pilot.go(r.points); check(t);
      stats_.blocks += from.distanceTo(here());
      if (res === "blocked") { if (++bumps > 6) break; continue; }
      if (res !== "arrived") { if (pilot.flying) await pilot.land(); return true; }
      if (!near) continue;
      if (await ok) { check(t); await pilot.touchdown(); if (!t.error) permit.flewWell(way); return true; }
      const no = Object.assign(place(...cells(end)), { at: Date.now() }); refused.push(no); noWalkOff.push(no); if (noWalkOff.length > 30) noWalkOff.shift();
      if (refused.length - had >= 3) break;
    }
    if (!flew) return false;
    // No place there that it can walk away from. Back to where it came from if that's near, else down
    // at the nearest good place, and on foot from there.
    check(t);
    if (here().distanceTo(start) < 96) { const r = await ask(spot(begin), { over: true }); check(t); if (r.end === "goal" && await pilot.go(r.points) === "arrived") { await pilot.touchdown(); return false; } }
    check(t); await pilot.land(); return true;
  }
  async function down() { hovering?.release(); if (pilot.landingNow()) await pilot.landingNow(); while (pilot.saving && !pilot.over) await sleep(50); }
  const busyInAir = () => pilot.flying || pilot.saving || !!pilot.landingNow() || !!hovering;

  pf.goto = function (goal) {
    const self = this, walk = () => real.goto.call(self, goal);
    if (!busyInAir() && !worth(goal) && !(testDue() && far())) return rescueWalk(walk(), goal, walk);
    return (async () => {
      endTrip(changed());
      const t = trip = { goal, error: null };
      try { real.setGoal.call(pf, null); } catch {}
      try {
        await down(); check(t);
        if (testDue() && far()) { await test(); check(t); }
        if (worth(goal)) await travel(goal, t); check(t);
      } catch (e) { if (t.error || pilot.over) throw e; log("warn", `Flying: ${e.message}; walking instead`); await down(); if (pilot.flying) await pilot.land(); }
      finally { if (trip === t) trip = null; }
      return walk();
    })();
  };
  // A walk that finds no way at all: perhaps there is one through the air.
  function rescueWalk(p, goal, walk) {
    if (!p || typeof p.catch !== "function") return p;
    return p.catch(async e => {
      if (e?.name !== "NoPath" || trip || busyInAir() || !worth(goal, 2)) throw e;
      const t = trip = { goal, error: null };
      let flew = false;
      try { flew = await travel(goal, t, { min: 2 }); check(t); } catch (x) { if (t.error) throw x; if (pilot.flying) await pilot.land(); } finally { if (trip === t) trip = null; }
      if (!flew) throw e;
      return walk();
    });
  }
  pf.setGoal = function (goal, dynamic = false) {
    if (trip) endTrip(changed());
    waiting = null;
    if (goal && busyInAir()) {
      // It is still coming down: the walk begins when it stands.
      const w = waiting = { goal, dynamic };
      down().then(() => { if (waiting === w) { waiting = null; real.setGoal.call(pf, goal, dynamic); } }).catch(() => {});
      return undefined;
    }
    return real.setGoal.call(this, goal, dynamic);
  };
  pf.stop = function () { if (trip) { endTrip(stopped()); return undefined; } waiting = null; return real.stop.call(this); };
  pf.isMoving = function () { return !!trip || !!waiting || pilot.flying || real.isMoving.call(this); };

  // One leg of a long walk (shared/hike.js). true: it got nearer.
  async function leg(goal) {
    if (trip || busyInAir() || !worth(goal)) return false;
    const t = trip = { goal, error: null };
    try { return await travel(goal, t); } catch { return false; } finally { if (trip === t) trip = null; if (pilot.landingNow()) await pilot.landingNow(); }
  }

  // ---- for builders: fly somewhere and hold still ----
  async function hover(spot) {
    const no = why => ({ ok: false, why, release: async () => {} });
    if (hovering) { hovering.release(); await down(); }
    if (trip || pilot.saving) return no("it is on its way somewhere");
    if (!wants()) return no("flying is off right now");
    const way = pilot.may(); if (!way) return no("the server doesn't let it fly");
    const at = new Vec3(Math.floor(spot.x) + 0.5, spot.y, Math.floor(spot.z) + 0.5), cell = place(...cells(at)), t = trip = { goal: null, error: null };
    try {
      try { real.setGoal.call(pf, null); } catch {}
      const r = await plan({ air: pilot.air, from: here(), goal: { heuristic: n => n.distanceTo(cell), isEnd: n => n.x === cell.x && n.y === cell.y && n.z === cell.z }, over: way !== "plain", lands: false, rule: pilot.kept, stop: () => !!t.error || pilot.over });
      check(t);
      if (r.end !== "goal") return no("there is no way through the air to it");
      if (!await pilot.takeoff(way)) return no("the server didn't let it fly");
      const res = await pilot.go([...r.points, at]); check(t);
      if (res !== "arrived") { await pilot.land(); return no("it was stopped on the way"); }
    } catch (e) { return no(e.message); } finally { if (trip === t) trip = null; }
    let done = null;
    const mine = hovering = { ok: true, why: null, get holding() { return hovering === mine && pilot.flying; }, release() { return done ||= (hovering === mine ? (hovering = null, pilot.land()) : Promise.resolve()); } };
    return mine;
  }

  // ---- trying it out ----
  // Only with the choice "try": low over solid ground, first two seconds, then six (the game's own rule
  // ends a flight after four), a few blocks to the side, and down from six blocks. The first pull-back or
  // kick ends it, and then nobody tries again for a week or a month.
  const testDue = () => !testing && permit.includes(bot.torikId) && permit.choice() === "try" && permit.plain() === "unknown" && !pilot.mayfly() && Date.now() > Math.max(restBot, restUntil);
  function far() { try { const h = require("../../shared/home").homeOf(bot); return !h || Math.hypot(h.x - here().x, h.z - here().z) >= HOME_FAR; } catch { return true; } }
  function clearSpot() {
    if (!bot.entity?.onGround) return null;
    const [x, y, z] = cells(here()), a = pilot.air; a.fresh();
    for (let i = -1; i <= 1; i++) for (let k = -1; k <= 1; k++) { if (a.kind(x + i, y - 1, z + k) !== 1) return null; for (let j = 0; j < 10; j++) if (a.kind(x + i, y + j, z + k) !== 0) return null; }
    return new Vec3(x + 0.5, y, z + 0.5);
  }
  async function test({ anywhere = false } = {}) {
    const say = (result, why) => ({ result, why });
    if (testing) return say("busy", "another bot is trying it right now");
    if (!pilot.arrived) return say("later", "the bot is still logging in");
    if (bot.torikHold || bot.currentWindow || bot.targetDigBlock || busyInAir() || bot.vehicle) return say("later", "the bot is busy");
    if (!anywhere && !far()) return say("later", "the bot is near its home");
    for (let i = 0; i < 30 && bot.entity && !bot.entity.onGround; i++) await sleep(100);
    const base = testing ? null : clearSpot(); if (!base) return say("later", "it needs solid ground three blocks wide with ten blocks of open air above");
    testing = { bot };
    const pulls = pilot.pulls, health = bot.health, up = n => base.offset(0, n, 0);
    let ended = null; const kicked = r => { ended = typeof r === "string" ? r : JSON.stringify(r); }; bot.on("kicked", kicked);
    const bad = () => ended !== null ? "kicked" : pilot.pulls > pulls ? "pulled" : pilot.over || !bot.entity ? "gone" : bot.torikHold || bot.health < health - 3 ? "disturbed" : null;
    const hold = async ms => { for (const end = Date.now() + ms; Date.now() < end && !bad() && pilot.flying;) await sleep(50); return bad() || (pilot.flying ? null : "disturbed"); };
    const to = async (...p) => { const r = await pilot.go(p); return bad() || (r === "arrived" ? null : "disturbed"); };
    try {
      log("info", "Flying: trying it out on this server, low over the ground");
      const rounds = [
        async () => await to(up(1.2)) || await hold(2000) || await to(base),
        async () => await to(up(1.2)) || await to(base.offset(0.4, 1.2, 0), base.offset(-0.4, 1.2, 0), up(1.2)) || await hold(6000) || await to(base),
        async () => await to(up(6)) || await to(base)
      ];
      let why = null;
      for (const round of rounds) {
        await pilot.takeoff("plain"); why = await round();
        if (pilot.flying) { if (why) await pilot.land(); else await pilot.touchdown(); }
        if (!why) { await sleep(700); why = bad(); }
        if (why) break;
      }
      if (why === "gone") { await sleep(500); if (ended !== null) why = "kicked"; }
      if (why === "kicked" && !(NOT_FOR_FLYING.test(ended) && !/fl(y|ight)|float|hover/i.test(ended))) { permit.plainNo("kicked while trying", true); log("warn", "Flying: the server kicks for it; bots walk here"); return say("no", "the server kicked it"); }
      if (why === "pulled") { permit.plainNo("pulled back while trying"); log("info", "Flying: the server pulls bots back; bots walk here"); return say("no", "the server pulled it back"); }
      if (why) { restBot = Date.now() + REST_MS; return say("later", "something got in between"); }
      if (bot.health < health) { permit.plainNo("landing hurts"); return say("no", "coming down hurt it"); }
      permit.plainYes("tried"); log("info", "Flying works on this server"); return say("yes", "flying works here");
    } finally { bot.removeListener("kicked", kicked); testing = null; }
  }
  // Has the server a /fly for its bots? One bot asks, once.
  async function askCommand() {
    if (testing || !pilot.arrived || !permit.includes(bot.torikId) || permit.choice() === "off" || permit.command() !== "unknown" || pilot.mayfly() || bot.torikHold || !bot.entity) return;
    testing = { bot };
    try { const yes = await pilot.askFly("test", 5000); if (pilot.over) return; permit.commandIs(yes); log("info", yes ? "Flying: this server has /fly for bots" : "Flying: no /fly for bots on this server"); } finally { testing = null; }
  }

  const self = { bot, pilot, leg, hover, test, askCommand, may: () => pilot.may(), can: () => wants() && !!pilot.may(), stats: stats_, busy: busyInAir };
  bot.torikFlight = self; bots.set(bot, self);
  bot.once("end", () => { bots.delete(bot); if (testing?.bot === bot && !trip) testing = null; if (trip) { const t = trip; trip = null; t.error = stopped(); } });
  return self;
}

// The server's /fly is asked for once somebody has been online for a while.
let timer = null;
function watchBots(online, every = 15000) {
  clearInterval(timer);
  timer = setInterval(() => {
    if (permit.choice() === "off" || permit.command() !== "unknown" || testing) return;
    for (const f of bots.values()) if (permit.includes(f.bot.torikId) && !f.pilot.mayfly() && online(f.bot)) { f.askCommand().catch(() => {}); return; }
  }, every);
  timer.unref?.();
}
const of = bot => bots.get(bot) || null;
const api = {
  can: bot => { try { return !!of(bot)?.can(); } catch { return false; } },
  hover: (bot, spot) => of(bot)?.hover(spot) ?? Promise.resolve({ ok: false, why: "it isn't online", release: async () => {} })
};
function status(nameOf = () => null) {
  const k = permit.known();
  return { choice: permit.choice(), only: permit.only(), plain: permit.plain(), command: permit.command(), why: k.plain?.why || null, at: k.plain?.at || null, until: k.plain?.until || null, speed: permit.speed("plain"),
    resting: Date.now() < restUntil, testing: testing ? nameOf(testing.bot) : null,
    bots: [...bots.values()].map(f => ({ name: nameOf(f.bot), ability: f.pilot.mayfly(), flying: f.pilot.flying, flights: f.stats.flights, blocks: Math.round(f.stats.blocks), pulls: f.pilot.pulls, saved: f.pilot.saved })).filter(b => b.name) };
}
module.exports = { install, api, of, bots, status, permit, watchBots, planStats: stats, _reset() { testing = null; recentPulls = []; restUntil = 0; bots.clear(); } };
