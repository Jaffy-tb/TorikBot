// Kill Aura: hits what it may hit within reach, as fast as the weapon recharges. With Defend it
// also walks up to a hostile mob that comes close.
const creatures = require("./creatures");
const items = require("./items");
const { Vec3 } = require("vec3");
const FIGHT_MS = 1500;
const SWORD_CHARGE = 0.65, SWEEPS_ABOVE = 0.88;   // a sword sweeps only above 90% charge
const REST_MS = 120000, HITS_ARMED = 25, HITS_BARE = 80;
const CHASE_TO = 2, STUCK_MS = 6000, CHASE_MS = 20000, LOOK_MS = 1000;
const SHOOTS_FROM = 20;   // a guard goes this far for what hurts its ward: archers keep their distance

module.exports = function createAura(guard) {
  const { bot, hands } = guard;
  let swungAt = 0, foughtAt = 0, target = null, before = null, best = null, bestFor = null, chase = null, switching = false;
  const struck = new Set(), streak = { id: null, n: 0 };   // ids it has hit; hits in a row on one
  const resting = new Map(), refused = new Map();   // by entity id, by item name
  const self = { label: "Kill Aura", on: o => o.killAura, run, stop, died, gone, hits: 0, kills: 0, lastTarget: null, text: "Kill Aura is off",
    isFighting: () => !!guard.options.killAura && Date.now() - foughtAt < FIGHT_MS, chasing: () => chase?.entity || null };

  const eye = () => bot.entity.position.offset(0, bot.entity.eyeHeight || 1.62, 0);
  function distanceTo(from, e) {
    const half = (e.width || 0.6) / 2, gap = (v, lo, hi) => v < lo ? lo - v : v > hi ? v - hi : 0, p = e.position;
    return Math.hypot(gap(from.x, p.x - half, p.x + half), gap(from.y, p.y, p.y + (e.height || 1.8)), gap(from.z, p.z - half, p.z + half));
  }
  function sees(from, e) {
    const to = e.position.offset(0, (e.height || 1.8) / 2, 0), way = to.minus(from), d = way.norm();
    if (d < 0.1) return true;
    try { return !bot.world.raycast(from, way.scaled(1 / d), d); } catch { return false; }
  }
  const rests = e => { const until = resting.get(e.id); if (!until) return false; if (Date.now() < until) return true; resting.delete(e.id); return false; };
  const allowed = (e, o) => e.isValid !== false && !rests(e) && creatures.mayHit(bot, e, o, guard.who);
  function* everyone(radius, o) { yield* guard.mobs.around(radius); if (o.auraPlayers) yield* guard.people.around(radius); }

  function pick(o) {
    const from = eye(), close = [];
    for (const e of everyone(o.auraRange + 3, o)) {
      if (!e.position) continue;
      const d = distanceTo(from, e);
      if (d <= o.auraRange && allowed(e, o)) close.push([d, e]);
    }
    if (close.length > 1) close.sort((a, b) => a[0] - b[0]);
    for (const [d, e] of close.slice(0, 6)) if (d <= o.auraWallsRange || sees(from, e)) return e;
    return null;
  }

  // ---- weapon ----
  function bestWeapon(o) {
    if (bestFor?.moves === guard.moves && bestFor.sword === o.auraWeapon && Date.now() < bestFor.until) return best;
    bestFor = { moves: guard.moves, sword: o.auraWeapon, until: Date.now() + 5000 };
    const bag = hands.carried().filter(i => Date.now() >= (refused.get(i.name) || 0));
    const swords = o.auraWeapon === "sword" ? bag.filter(i => items.kindOf(i.name) === "sword") : [];
    const score = swords.length ? i => items.byXp(items.swordFacts(i, bot.registry)) : i => [items.weaponScore(i, bot.registry)];
    best = null; let top = swords.length ? [-1] : [0];
    for (const i of swords.length ? swords : bag) {
      const s = score(i), c = items.compare(s, top);
      if (c > 0 || (c === 0 && best && i.slot === 36 + bot.quickBarSlot)) { best = i; top = s; }
    }
    return best;
  }
  const holds = item => bot.heldItem?.slot === item.slot && bot.heldItem?.name === item.name;
  function take(item, then) {
    switching = true;
    if (bot.targetDigBlock) { try { bot.stopDigging(); } catch {} }
    guard.inTime(hands.exclusive(() => hands.hold(item))).then(() => { swungAt = Date.now(); }, e => {
      refused.set(item.name, Date.now() + 60000); bestFor = null;
      self.text = then = `couldn't hold ${item.name}: ${e.message}`;
      guard.log("warn", `Kill Aura: couldn't hold ${item.name}: ${e.message}`);
    }).finally(() => { switching = false; });
  }
  function putBack() {
    if (!before || guard.closed || switching || hands.busy || bot.currentWindow) return;
    const was = before; before = null;
    if (was === "nothing") { const free = [...Array(9).keys()].find(i => !hands.slots()[36 + i]); if (free !== undefined) hands.exclusive(() => hands.back(free)).catch(() => {}); return; }
    const all = hands.carried(), item = all.find(i => i === was) || all.find(i => i.name === was.name);
    if (item && !holds(item)) hands.exclusive(() => hands.hold(item)).catch(() => {});
  }

  // ---- the tick ----
  function waitingFor() {
    if (guard.eating()) return "waiting: eating";
    if (bot.entity?.elytraFlying) return "waiting: gliding";   // a look at a mob would steer it there
    if (switching || hands.busy) return "waiting: switching items";
    if (bot.currentWindow) return `waiting: a ${String(bot.currentWindow.type || "").replace(/^minecraft:/, "") || "container"} window is open`;
    if (bot.usingHeldItem) return "waiting: using its held item";
    return null;
  }
  // A full-charge sword hit also hurts what stands around the target.
  function neighbourAtRisk(e, o) {
    const close = n => n !== e && n !== bot.entity && n.position && Math.abs(n.position.x - e.position.x) < 2.2 && Math.abs(n.position.z - e.position.z) < 2.2 && Math.abs(n.position.y - e.position.y) < 1.5;
    for (const n of guard.mobs.around(o.auraRange + 3)) if (close(n) && creatures.mustSpare(bot, n, o, guard.who)) return true;
    for (const n of guard.people.around(o.auraRange + 3)) if (close(n) && creatures.mustSpare(bot, n, o, guard.who)) return true;
    return false;
  }
  function run(o) {
    const wait = waitingFor();
    if (wait) { self.text = wait; return 2; }
    target = pick(o);
    if (!target) {
      if (Date.now() - foughtAt >= FIGHT_MS) putBack();
      const chasing = follow(o);
      self.text = chasing ? `going after ${creatures.label(bot, chasing)}` : "no mob it may hit in reach";
      return guard.mobs.around(o.auraRange + 3).length ? 2 : 5;
    }
    endChase();
    foughtAt = Date.now();
    self.lastTarget = creatures.label(bot, target); self.text = `hitting ${self.lastTarget}`;
    if (o.auraAutoSwitch) {
      const weapon = bestWeapon(o);
      if (weapon && !holds(weapon)) { before ??= bot.heldItem || "nothing"; take(weapon); return 1; }
    }
    const held = bot.heldItem?.name, isSword = items.kindOf(held) === "sword";
    const full = 1000 / items.hitsPerSecond(held) + 25, since = Date.now() - swungAt;
    const ticks = ms => Math.max(1, Math.min(5, Math.floor(ms / 50)));
    if (since < full * SWORD_CHARGE) return ticks(full * SWORD_CHARGE - since);
    const gentle = isSword && (o.auraNoSweep || neighbourAtRisk(target, o));
    if (gentle && since > full * SWEEPS_ABOVE) { bot.swingArm(); swungAt = Date.now(); return ticks(full * SWORD_CHARGE); }   // a swing in the air empties the charge
    if (!gentle && since < full) return ticks(full - since);
    hit(target, isSword || items.kindOf(held) === "axe");
    return ticks(full * SWORD_CHARGE);
  }
  function hit(e, armed) {
    const p = e.position;
    bot.lookAt(new Vec3(p.x, p.y + (e.height || 1.8) * 0.6, p.z), true)?.catch?.(() => {});
    bot.attack(e);
    swungAt = Date.now(); self.hits++;
    struck.add(e.id);
    if (streak.id !== e.id) { streak.id = e.id; streak.n = 0; }
    const n = ++streak.n;
    if (n < (armed ? HITS_ARMED : HITS_BARE)) return;
    streak.id = null; resting.set(e.id, Date.now() + REST_MS);
    guard.log("info", `Kill Aura: ${n} hits on the ${creatures.label(bot, e)} and it didn't die (the server isn't taking the hits, maybe through a block); ignoring it for 2 minutes`);
  }
  function died(e) { if (e && struck.delete(e.id)) self.kills++; }
  function gone(e) { struck.delete(e.id); resting.delete(e.id); if (chase?.entity === e) endChase(); }

  // ---- Defend ----
  // What it looks after: the bot itself, or what another plugin has it guard. auraWard() says
  // { position, radius } each time, or null while there is nothing to look after.
  function ward(o) {
    const w = o.auraWard?.();
    return w?.position ? { position: w.position, radius: w.radius, slack: 4, other: true } : { position: bot.entity.position, radius: o.defendRadius, slack: 8, other: false };
  }
  const mostOf = (e, w) => w.other && creatures.wantsIt(e) ? Math.max(w.radius, SHOOTS_FROM) : w.radius;
  const after = e => creatures.kindOf(e) === "hostile" && e.name !== "creeper";
  // Whom to go after, nearest to the ward first. A guard also goes for creepers, and for what attacked its ward.
  function intruder(o, w, from) {
    if (!w.other) return guard.mobs.within(w.radius, e => after(e) && Math.abs(e.position.y - bot.entity.position.y) <= 6 && allowed(e, o)).slice(0, 4).find(f => f.distance <= 3 || sees(from, f.entity))?.entity;
    const wanted = e => { const k = creatures.kindOf(e); return (k === "hostile" || k === "player" || creatures.wantsIt(e)) && Math.abs(e.position.y - w.position.y) <= 6 && e.position.distanceTo(w.position) <= mostOf(e, w) && allowed(e, o); };
    const reach = Math.max(w.radius, SHOOTS_FROM) + w.position.distanceTo(bot.entity.position), eyes = w.position.offset(0, 1.62, 0);
    return [...guard.mobs.within(reach, wanted), ...(o.auraPlayers ? guard.people.within(reach, wanted) : [])].map(f => ({ ...f, off: f.entity.position.distanceTo(w.position) }))
      .sort((a, b) => a.off - b.off).slice(0, 6).find(f => f.distance <= 3 || f.off <= 3 || sees(from, f.entity) || sees(eyes, f.entity))?.entity;
  }
  const start = (entity, t) => { chase = { entity, closest: entity.position.distanceTo(bot.entity.position), gainedAt: t, since: t, lookedAt: t, goalAt: 0, goal: null }; };
  function follow(o) {
    if (!o.auraDefend || guard.options.flight || bot.torikHold || !bot.pathfinder) return endChase();
    const t = Date.now(), from = eye(), w = ward(o);
    if (!chase || !allowed(chase.entity, o) || chase.entity.position.distanceTo(w.position) > mostOf(chase.entity, w) + w.slack) {
      endChase();
      const found = intruder(o, w, from);
      if (!found) return null;
      start(found, t);
    } else if (w.other && t - chase.lookedAt >= LOOK_MS) {
      // Something else got to the ward meanwhile: that goes first.
      chase.lookedAt = t;
      const found = intruder(o, w, from), off = e => e.position.distanceTo(w.position);
      if (found && found !== chase.entity && off(found) < off(chase.entity) - 4) { endChase(); start(found, t); }
    }
    const d = chase.entity.position.distanceTo(bot.entity.position);
    if (d <= chase.closest - 0.5) { chase.closest = d; chase.gainedAt = t; }
    if (t - chase.gainedAt > STUCK_MS || t - chase.since > CHASE_MS) {
      resting.set(chase.entity.id, t + 60000);
      guard.log("info", `Defend: couldn't get to the ${creatures.label(bot, chase.entity)}; ignoring it for a minute`);
      return endChase();
    }
    foughtAt = t;
    if (t - chase.goalAt >= 1000 && bot.pathfinder.goal !== chase.goal || !chase.goal) {
      chase.goalAt = t; chase.goal = new guard.goals.GoalFollow(chase.entity, CHASE_TO);
      bot.pathfinder.setGoal(chase.goal, true);
    }
    return chase.entity;
  }
  // Clears only its own walk, never a job's.
  function endChase() {
    const c = chase; chase = null;
    if (c?.goal && bot.pathfinder?.goal === c.goal) { try { bot.pathfinder.setGoal(null); bot.clearControlStates(); } catch {} }
    return null;
  }
  function stop() { endChase(); target = null; foughtAt = 0; self.text = "Kill Aura is off"; putBack(); }
  return self;
};
