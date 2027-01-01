"use strict";
// Long trips with an elytra (Settings → General → Flying, off from the start). Real gliding with rockets, as a
// player does it, on any server; flying where a server allows flight is flight/.
//   bot.torikElytra.trip(to, { interrupted }): from where it is to near `to` ({ x, y, z }, y may be null).
//     true: it flew and stands again, nearer than before. false: nothing happened, so walk.
//   TorikBotShared.elytra.can(bot), .trip(bot, to, opts): the same for plugins.
//   .supply(bot, { interrupted }): takes an elytra and rockets along now, before a job far away. true: it can glide.
// What it lacks it takes out of the storage chests close by (supply.js), and does without when they have none.
// shared/hike.js asks before every leg of a long walk. The walk is the plan and this is an extra: without an elytra,
// rockets or open sky the bot walks, and it always walks the last part, from a place it can walk away from.
const { createPilot, KEEP } = require("./pilot");
const { createGear } = require("./gear");
const supply = require("./supply");
const settings = require("./settings");
const { FLOOR } = require("../flight/air");
const speed = require("../speed");
const { heldByOther } = require("../../shared/walk-limit");
const { worldOf } = require("../../shared/commands");
const wait = ms => new Promise(r => setTimeout(r, ms));
const FAR = 200, AWAY = 32;           // blocks: shorter ways are walked; how far from the goal it lands (homes and builds are there)
const ROCKETS = 2 + KEEP;             // no take-off with fewer
const LOOK_ROUND = 28, SPOTS = 16, LOOKS = 240, WALK_MS = 25000, SUPPLY_MS = 120000;
const AGAIN_MS = 60000, REST_MS = 10 * 60000;
const NOT_FOR_FLYING = /restart|clos(ed|ing)|shut|stopp|timed? ?out|reboot|maintenance|full|already|another location/i;
const FELL = 5;
const bots = new Map();
let refused = [];                     // when the server didn't let a bot glide

function install(bot, { log = () => {}, ready = () => true } = {}) {
  if (!bot || bots.has(bot)) return null;
  const set = () => { try { return setup(bot, { log, ready }); } catch (e) { log("warn", `Elytra flights not set up: ${e.message}`); return null; } };
  if (bot.pathfinder) return set();
  bot.once("inject_allowed", () => set());
  return null;
}
function setup(bot, { log, ready }) {
  const pf = bot.pathfinder; if (!pf || pf.__torikElytra || !bot._client?.on) return null;
  pf.__torikElytra = true;
  const id = () => bot.torikId ?? bot.username, combat = () => globalThis.TorikBotShared?.combat || null;
  const real = { goto: pf.goto, setGoal: pf.setGoal, stop: pf.stop, isMoving: pf.isMoving };
  const kept = (x, y, z) => { let c = 0; const { Vec3 } = require("vec3"); for (const r of pf.movements?.exclusionAreasStep || []) { try { c += Number(r({ position: new Vec3(x, y, z), name: "air", type: 0, shapes: [] })) || 0; } catch {} } return c; };
  const gear = createGear(bot, { settings, id, pace: ms => speed.wait(bot, "verify", ms) });
  let eyes = null; const plan = (from, to) => { eyes ||= require("../../shared/lookout").lookout(bot); return eyes.plan(to, { from, within: 6, rules: pf.movements?.exclusionAreasStep || [] }); };
  const pilot = createPilot(bot, { gear, log, kept, plan });
  let busy = null, own = null, atChests = false, rules = null, supplyAgain = 0, noStock = null, restUntil = 0, triedAt = null, peak = null, waiting = null, over = false, lastAir = 0;

  // Why it can't fly now, or null. Without what it lacks in the bag: it may be able to get that.
  const lacks = () => !gear.wings() ? "it has no elytra that is good for a flight" : gear.rockets() < ROCKETS ? `it has fewer than ${ROCKETS} rockets without stars` : null;
  function no(bag = true, mine = null) {
    if (over || !bot.entity || !ready()) return "it isn't online";
    if (!settings.allows(id())) return "it is switched off";
    if (settings.resting()) return settings.resting().why;
    if (!["overworld", "the_end"].includes(worldOf(bot))) return "there is no open sky in this world";
    if (bag && lacks()) return lacks() + (noStock ? `, and ${noStock}` : "");
    if (busy && busy !== mine || pilot.flying || bot.torikFlying || bot.torikSaving || bot.torikHold || bot.vehicle || bot.currentWindow || combat()?.isSteering?.(id())) return "it is busy";
    // NoFall says "on the ground" in a fast fall, which shuts the wings. Combat from 2.2.18 on knows them.
    if (/packet|both/.test(combat()?.noFall?.(id()) || "") && !combat().knowsWings) return "Combat & safety needs an update first";
    return null;
  }
  const flat = q => Math.hypot(q.x + 0.5 - bot.entity.position.x, q.z + 0.5 - bot.entity.position.z);
  const middle = s => bot.entity.position.clone().set(s.x + 0.5, s.y, s.z + 0.5);

  // A walk of its own, to a chest or to open sky. It never digs or places anything: homes are where trips begin.
  function plainRules() {
    const { Movements } = require("mineflayer-pathfinder"), m = new Movements(bot);
    m.canDig = false; m.allow1by1towers = false; m.scafoldingBlocks = []; m.allowParkour = false; m.maxDropDown = 3; m.infiniteLiquidDropdownDistance = false; return m;
  }
  async function go(goal, ms, stop) {
    const before = pf.movements; let timer, look; pf.setMovements(rules ||= plainRules()); own = goal;
    try { await Promise.race([real.goto.call(pf, goal), new Promise((_, no) => { timer = setTimeout(() => no(new Error("walking took too long")), ms); look = setInterval(() => { if (stop()) no(new Error("interrupted")); }, 200); })]); }
    finally { clearTimeout(timer); clearInterval(look); own = null; if (busy) try { real.setGoal.call(pf, null); bot.clearControlStates(); } catch {} try { if (before && pf.movements === rules) pf.setMovements(before); } catch {} }
  }
  // What it lacks, out of the chests close by. After a try that came to nothing it leaves them alone for a while.
  async function stock(stop) {
    if (Date.now() < supplyAgain) return !lacks();
    let p; try { p = supply.plan(bot, gear, ROCKETS); } catch (e) { p = { why: e.message }; }
    supplyAgain = Date.now() + AGAIN_MS; const none = why => { if (lacks()) { if (why !== noStock) log("info", `Elytra: ${why}; walking`); noStock = why; } return !lacks(); };
    if (!p) { noStock = null; return true; } if (p.why) return none(p.why);
    const end = Date.now() + SUPPLY_MS, check = () => { if (stop() || Date.now() > end) throw Object.assign(new Error(stop() ? "interrupted" : "it took too long"), { name: "CancelledError" }); };
    supplyAgain = Date.now() + REST_MS;
    noStock = null; atChests = true;   // opening a chest stops a walk first
    try { await supply.fetch(bot, gear, p, { walk: (goal, _what, ms = 60000) => go(goal, ms, () => stop() || Date.now() > end), check, least: ROCKETS, log }); return none("it couldn't get an elytra and rockets out of storage"); }
    catch (e) { if (stop()) supplyAgain = Date.now() + AGAIN_MS; return none(`getting an elytra and rockets out of storage failed: ${e.message}`); }
    finally { atChests = false; }
  }
  // Before a job far away: has it all it needs, or does it get that now?
  async function prepare({ interrupted = () => false } = {}) {
    if (no(false)) return false;
    const token = busy = {}, stop = () => busy !== token || over || !bot.entity || heldByOther(bot) || !!interrupted();
    try { return await stock(stop); } finally { if (busy === token) busy = null; }
  }

  // Somewhere close with open sky: where it stands, else a short walk away.
  async function takeoff(to, stop) {
    const p = bot.entity.position, here = { x: Math.floor(p.x), y: Math.floor(p.y + 1e-3), z: Math.floor(p.z) };
    if (bot.entity.onGround && pilot.wayUp(p, to)) return true;
    // Any of several places will do, ring by ring. Those on its own level first: the closest ones are often the roof over its head.
    const { goals } = require("mineflayer-pathfinder"), good = [], other = []; let looked = performance.now(), tries = 0;
    for (let r = 2; r <= LOOK_ROUND && good.length < SPOTS && tries < LOOKS; r += 2) for (let i = 0, n = r * 3; i < n; i++) {
      if (performance.now() - looked > 5) { await wait(10); if (stop()) return false; looked = performance.now(); }
      const x = Math.floor(p.x + Math.cos(i / n * 2 * Math.PI) * r), z = Math.floor(p.z + Math.sin(i / n * 2 * Math.PI) * r), t = pilot.land.top(x, z);
      if (!t || t.kind !== FLOOR || Math.abs(t.y - here.y) >= 12 || kept(x, t.y, z) >= 40) continue;
      const s = { x, y: t.y, z }, list = Math.abs(t.y - here.y) <= 2 ? good : other;
      if (list.length < SPOTS && (list === good || tries < LOOKS / 2) && ++tries && pilot.wayUp(middle(s), to)) list.push(s);
    }
    good.push(...other);
    if (!good.length) return false;
    try { await go(new goals.GoalCompositeAny(good.map(s => new goals.GoalBlock(s.x, s.y, s.z))), WALK_MS, stop); } catch (e) { if (/^(GoalChanged|PathStopped)$/.test(e.name)) return false; }
    if (stop()) return false;
    for (let i = 0; i < 20 && bot.entity && !bot.entity.onGround; i++) await wait(50);
    return !!bot.entity?.onGround && !!pilot.wayUp(bot.entity.position, to);
  }
  const walk = why => { self.last = why; return false; };
  async function trip(to, { interrupted = () => false, min = FAR } = {}) {
    if (!to || !bot.entity || flat(to) < min || no(false)) return false;
    if (Date.now() < restUntil || triedAt && Date.now() - triedAt.at < AGAIN_MS && triedAt.p.distanceTo(bot.entity.position) < 40) return false;
    const token = busy = {}, stop = () => busy !== token || over || !bot.entity || heldByOther(bot) || !!interrupted(), before = flat(to), bar = bot.quickBarSlot;
    triedAt = { at: Date.now(), p: bot.entity.position.clone() };
    let r = null, geared = false;
    try {
      if (!await stock(stop) || stop() || no(true, token)) return false;
      if (!await takeoff(to, stop) || stop()) return walk("there is no open sky close by");
      geared = true; if (!await gear.ready() || stop() || !bot.entity.onGround) return walk("it couldn't put its elytra on");
      const up = pilot.wayUp(bot.entity.position, to); if (!up) return walk("there is no open sky close by");
      r = await pilot.fly({ x: to.x, y: to.y, z: to.z }, { up, stop: () => stop() || !settings.allows(id()) || !!settings.resting(), away: AWAY });
      lastAir = Date.now();
    } catch (e) { log("warn", `Elytra: ${e.message}`); return false; }
    finally {
      if (geared && !over && bot.entity) { try { if (bot.quickBarSlot !== bar) bot.setQuickBarSlot(bar); await gear.back(); } catch {} }
      if (busy === token) busy = null;
    }
    if (over || !bot.entity) return false;
    self.last = null;
    if (r.flew) log("info", `Elytra: flew ${r.blocks} blocks in ${r.seconds} s with ${r.rockets} rocket${r.rockets === 1 ? "" : "s"}, ${Math.round(flat(to))} blocks to go${r.why ? ` (it came down because ${r.why})` : ""}`);
    else { log("info", `Elytra: no flight, ${r.why || "it came down at once"}; walking`); if (r.why !== "stopped") restUntil = Date.now() + REST_MS; }
    if (r.flew && r.why && r.why !== "stopped") restUntil = Date.now() + REST_MS;   // it couldn't get there; no flight after every few steps
    if (r.flew && r.far < 0.4 * r.blocks) restUntil = Date.now() + 3 * REST_MS;   // it had to turn back; it would have to again
    if (r.pulls >= 3) restUntil = Date.now() + 6 * REST_MS;
    if (/^the server/.test(r.why || "")) {
      const t = Date.now(); refused = refused.filter(x => t - x < settings.HOUR); refused.push(t);
      if (refused.length >= 3) { refused = []; settings.rest("this server doesn't let bots glide", 24 * settings.HOUR); log("warn", "Elytra: the server kept bots from gliding three times; bots walk for a day"); }
    }
    return r.flew && flat(to) < before - 24;
  }

  // ---- others that want to move it: first it lands ----
  const inAir = () => pilot.flying;
  async function landed() { pilot.stop(); for (const end = Date.now() + 120000; pilot.flying && !over && Date.now() < end;) await wait(50); }
  // Still getting ready on the ground: then there is no flight.
  const instead = () => { if (busy && !pilot.flying) busy = null; };
  pf.goto = function (goal) { instead(); const me = this; return inAir() ? landed().then(() => real.goto.call(me, goal)) : real.goto.call(me, goal); };
  pf.setGoal = function (goal, dynamic = false) {
    if (goal ? goal !== own : !own && !atChests) instead(); waiting = null; if (!inAir()) return real.setGoal.call(this, goal, dynamic);
    if (!goal) { pilot.stop(); return undefined; }
    const w = waiting = { goal }; landed().then(() => { if (waiting === w) { waiting = null; real.setGoal.call(pf, goal, dynamic); } }).catch(() => {});
    return undefined;
  };
  pf.stop = function () { instead(); waiting = null; if (inAir()) { pilot.stop(); return undefined; } return real.stop.call(this); };
  pf.isMoving = function () { return pilot.flying || !!waiting || real.isMoving.call(this); };

  // ---- a fall with the elytra on: it opens its wings and comes down softly ----
  bot.on("physicsTick", () => {
    const e = bot.entity, p = e?.position; if (!p) return;
    if (pilot.flying) { lastAir = Date.now(); peak = p.y; return; }
    if (e.onGround || e.isInWater || e.isInLava || peak === null || p.y > peak || bot.vehicle || bot.torikFlying) { peak = p.y; return; }
    // It came back into the game in mid-glide: the server still has its wings open and nobody steers.
    if (e.elytraFlying && gear.open()) { if (!pilot.land.top(p.x, p.z)) return; peak = p.y; pilot.save()?.then(() => { if (!over) log("info", `Elytra: came back in the air and ${bot.entity?.onGround ? "landed" : "came down"}`); }); return; }
    if (peak - p.y < FELL || !settings.allows(id()) || !ready() || !gear.open() || combat()?.noFall?.(id()) && !combat().knowsWings) return;
    const t = pilot.land.top(p.x, p.z), deep = !t ? 0 : peak - t.y; if (!(deep > 8)) return;
    peak = p.y; const saved = pilot.save(); saved?.then(r => { if (!over) log("info", `Elytra: opened its wings in a fall${bot.entity?.onGround ? " and landed" : ""}`); });
  });
  bot.on("kicked", reason => {
    const text = typeof reason === "string" ? reason : JSON.stringify(reason) || "";
    if (Date.now() - lastAir > 3000 || NOT_FOR_FLYING.test(text) && !/fl(y|ight)|float|elytra/i.test(text)) return;
    settings.rest("the server kicked a bot while it glided", 24 * settings.HOUR); log("warn", "Elytra: the server kicked a bot that glided; bots walk for a day");
  });
  bot.on("death", () => { if (Date.now() - lastAir > 1500) return; settings.rest("a bot died while gliding", 24 * settings.HOUR); log("warn", "Elytra: a bot died while gliding; bots walk for a day"); });
  // The chestplate of a flight that a restart or a lost connection cut short.
  const putBack = async () => { if (over || busy || pilot.flying || !settings.plate(id()) || !bot.entity?.onGround || bot.currentWindow || bot.torikHold || !ready()) return; try { if (await gear.back()) log("info", "Elytra: put its chestplate back on"); } catch {} };
  const again = setInterval(putBack, 30000); again.unref?.();

  const self = bot.torikElytra = { bot, last: null, trip, supply: prepare, can: () => !no(), why: no, pilot, gear, stats: pilot.stats, stop: () => pilot.stop() };
  bots.set(bot, self);
  bot.once("end", () => { over = true; clearInterval(again); bots.delete(bot); });
  return self;
}
const of = bot => bots.get(bot) || null;
const api = { can: bot => { try { return !!of(bot)?.can(); } catch { return false; } }, trip: (bot, to, o) => of(bot)?.trip(to, o) ?? Promise.resolve(false),
  supply: (bot, o) => of(bot)?.supply(o) ?? Promise.resolve(false),
  // For plugins that empty a bag: its rockets stay with a bot that may glide.
  keeps: (id, item) => /^(elytra|firework_rocket)$/.test(item?.name || "") && settings.allows(id) };
function status(nameOf = () => null) {
  const s = settings.load();
  return { on: s.on, only: s.bots, rest: settings.resting(), bots: [...bots.values()].map(f => ({ name: nameOf(f.bot), flying: f.pilot.flying, why: f.why(), flights: f.stats.flights, blocks: Math.round(f.stats.blocks), rockets: f.gear.rockets() })).filter(b => b.name) };
}
module.exports = { install, api, of, bots, status, settings, _reset() { bots.clear(); refused = []; } };
