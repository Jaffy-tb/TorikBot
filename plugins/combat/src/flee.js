// Run away when hurt at home. Mobs spawn inside the base whatever the owner does, so near home a
// bot doesn't fight them: it leaves, heals, and comes back when it's safe.
const lib = require("./core-lib");
const creatures = require("./creatures");
const { distSq } = require("./nearby");
const { at, squash, plainPos } = require("./text");
const OWNER = "flee";
const HURT_MS = 3000, LEAVE_UNDER = 5, AGAIN_MS = 5000, HIT_MEMORY_MS = 15000;
const REST = [10000, 60000, 180000, 300000], REST_MOB = [45000, 90000, 180000, 300000], REST_WINDOW = 15 * 60000;
const LONGEST_REST = 10 * 60000, FAR = 32;
// 2.0.2: how long a run-away command sent at once may take: after a hit, and with no hit
// (long enough for a 3 s warm-up elsewhere), then a short settle after the jump.
const QUICK = { hitMs: 1500, stillMs: 4500, settleMs: 600 };
const WATCH ={ radius: 32, everyMs: 2000, keepMs: 5 * 60000, near: 24, stayMs: 30000, returnMs: 10000, settleMs: 2500, trips: 3 };

// Listed mobs any bot has seen near home: entity id -> { name, x, y, z, t, id, by }.
function createWatch() {
  const seen = new Map();
  return {
    note(entity, name, id, by) { const p = entity.position; seen.set(entity.id, { name, x: p.x, y: p.y, z: p.z, t: Date.now(), id, by }); },
    tidy() { const old = Date.now() - WATCH.keepMs; for (const [k, s] of seen) if (s.t < old) seen.delete(k); },
    // The latest sighting near a place, not older than maxAge.
    near(place, maxAge) {
      let best = null;
      for (const s of seen.values()) if (Date.now() - s.t <= maxAge && distSq(s, place) <= WATCH.near ** 2 && (!best || s.t > best.t)) best = s;
      return best;
    }
  };
}

function createFlee(guard) {
  const { bot, id, hold, jobs, saved } = guard;
  let state = saved.fleeing.get(id), running = false, endedAt = 0, notedAt = 0, trip = null;
  let levels = [], hurtAt = 0, health = null, hitter = null, hitAt = 0;     // recent health, last damage
  let tracks = new Map(), wanted = null, wantedFrom = null, times = [];
  const self = { count: 0, last: null, problem: null, check, onHealth, onHurt, onDeath, resume, view, active: () => !!state };
  const save = () => saved.fleeing.set(id, state);
  const alive = () => !guard.closed && !!bot.entity && !hold.ended();
  const mode = () => guard.options;

  // ---- who is dangerous ----
  function listed(e) {
    const list = mode().fleeMobs;
    if (wantedFrom !== list) { wantedFrom = list; wanted = list.map(squash).filter(Boolean); tracks.clear(); }
    if (e.type === "player" && !guard.pretends(e)) return false;
    if (!wanted.length || !e.name) return false;
    const own = squash(e.type === "player" ? e.username : e.name);
    if (wanted.includes(own)) return true;
    const tag = squash(creatures.tag(bot, e));
    return !!tag && wanted.some(w => tag.includes(w));
  }
  // Those on the list, and mobs that look like players and have hit it.
  function dangers(radius) {
    const out = guard.mobs.within(radius, listed), had = new Set();
    for (const f of [...guard.pretenders(radius), ...guard.people.within(radius, listed)]) if (!had.has(f.entity)) { had.add(f.entity); out.push(f); }
    return had.size ? out.sort((a, b) => a.distance - b.distance) : out;
  }
  const hostile = e => creatures.kindOf(e) === "hostile";

  // ---- what happened to the bot ----
  function onHealth(ready) {
    const h = bot.health, t = Date.now();
    if (typeof h !== "number") return;
    if (health !== null && h < health) hurtAt = t;
    health = h;
    levels = levels.filter(l => t - l.t <= HURT_MS); levels.push({ t, h });
    if (ready) check();
  }
  function onHurt(entity, by) { if (entity === bot.entity) { hitAt = Date.now(); hitter = by && by !== bot.entity ? by : null; hurtAt = Math.max(hurtAt, hitter ? hitAt : 0); } }
  const lostLately = () => { const t = Date.now(); let top = bot.health; for (const l of levels) if (t - l.t <= HURT_MS && l.h > top) top = l.h; return top - bot.health; };
  const justHurt = () => Date.now() - hurtAt <= HURT_MS;

  // Why the bot should leave now, or null.
  function danger() {
    const o = mode(), near = dangers(o.fleeMobDistance), t = Date.now();
    for (const { entity: e, distance: d } of near) {
      const name = creatures.label(bot, e), why = threat(e, d, t);
      if (why) return { mob: true, why: `a ${name} is ${Math.round(d)} blocks away (${why})` };
    }
    for (const [k, tr] of tracks) if (t - tr[tr.length - 1].t > 3000) tracks.delete(k);
    const h = bot.health;
    if (!(h > 0)) return null;
    if (h >= o.fleeHealth) {
      const lost = lostLately();
      if (lost > 0 && h - lost < LEAVE_UNDER && ((hitter && t - hitAt <= HURT_MS) || guard.mobs.within(8, hostile).length)) return { why: `lost ${Math.round(lost)} health within 3 seconds, ${Math.round(h)}/20 left` };
      return null;
    }
    if (!justHurt()) return null;
    if (bot.food === 0 && !guard.mobs.within(16, hostile).length) return null;   // starving: leaving doesn't help
    return { why: `health ${Math.round(h)}/20` };
  }
  function threat(e, d, t) {
    const me = bot.entity.position, track = tracks.get(e.id) || [];
    while (track.length && t - track[0].t > 2000) track.shift();
    let why = null;
    if (e.name === "warden") why = "hits from afar";
    else if (d <= 6) why = "within 6 blocks";
    else if (justHurt()) why = "the bot was just hit";
    else if (bot.health < 20) why = `the bot is at ${Math.round(bot.health)}/20 health`;
    else if (Math.abs(e.position.y - me.y) <= 4) {
      // Did it come closer itself? Measured from where the bot stands now.
      for (const s of track) {
        const was = Math.sqrt(distSq(s, me));
        if (was - d >= 2) { why = `coming closer, ${was.toFixed(1)} -> ${d.toFixed(1)} blocks in ${((t - s.t) / 1000).toFixed(1)} s`; break; }
      }
    }
    track.push({ t, x: e.position.x, y: e.position.y, z: e.position.z }); tracks.set(e.id, track);
    return why;
  }
  function watch(t) {
    if (!mode().fleeWatch || t - notedAt < WATCH.everyMs) return;
    notedAt = t; guard.watch.tidy();
    for (const { entity: e } of dangers(WATCH.radius)) guard.watch.note(e, creatures.label(bot, e), id, guard.name);
  }
  // Twice a second and on every health change.
  function check() {
    if (guard.closed || !(bot.health > 0) || !bot.entity) return;
    const o = mode();
    if (!o.fleeLow && !o.fleeWatch) return;
    if (!guard.nearHome()) return;
    const t = Date.now();
    watch(t);
    if (!o.fleeLow || state || guard.hide.active() || t - endedAt < AGAIN_MS) return;
    const d = danger();
    if (d) begin(d);
  }

  // ---- leaving, resting, coming back ----
  function begin({ why, mob = false }) {
    state = { phase: "leaving", at: Date.now(), why, mob, from: plainPos(bot.entity.position), paused: [] };
    save(); levels = [];
    const cmd = mode().fleeCommand;
    self.count++; self.last = why; self.problem = null;
    const by = hitter && Date.now() - hitAt <= HIT_MEMORY_MS ? `; last hit by ${creatures.label(bot, hitter)}, ${Math.round(Math.sqrt(distSq(hitter.position, bot.entity.position)))} blocks away`
      : hitAt && Date.now() - hitAt <= HIT_MEMORY_MS ? "; last damage had no attacker (a fall, fire, hunger...)" : "";
    guard.log("warn", `Running away: ${why} at ${at(bot.entity.position)}${by}; ${cmd}`);
    guard.tell(`Running away: ${why}; ${cmd}, then back home when it's safe`);
    start();
  }
  // After a reconnect or a restart.
  function resume() {
    if (!state || running) return;
    if (state.phase === "leaving" && !guard.nearHome()) { state.phase = "healing"; save(); }
    start();
  }
  function start() {
    const me = trip = { over: false };
    running = true;
    hold.take(OWNER);
    jobs.pause(OWNER, "Running away", state.paused || []);
    state.paused = jobs.names(OWNER); save();
    hold.asHolder(OWNER, async () => {
      let end = null;
      try { end = await wholeTrip(); }
      catch (e) { if (alive()) { self.problem = e.message; guard.log("warn", `Running away: ${e.message}`); } }
      finally { if (!me.over) { running = false; guard.overrides.clear(id, OWNER); if (!guard.closed) finish(end); } }
    }, me);
  }
  // Hiding from a trace goes first: wait until this has the bot again.
  const myTurn = async () => { while (alive() && hold.top() !== OWNER) await guard.nap(500); };
  const interrupted = () => !alive() || hold.top() !== OWNER;

  async function wholeTrip() {
    let reason = null;
    for (let trips = 0; ; trips++) {
      if (state.phase === "leaving") {
        if (!await leave()) { if (!alive()) return null; self.problem = `${mode().fleeCommand} didn't go through`; guard.tell(`Running away: ${mode().fleeCommand} didn't go through; trying again if it's still in danger`); return null; }
        state.phase = "healing"; save();
      }
      if (state.phase === "healing") { reason = await rest(); if (!alive()) return null; state.phase = "returning"; save(); }
      if (!await goHome()) return null;
      const still = reason !== "food" && state.mob && mode().fleeWatch ? await lookAround() : null;
      if (!still || !alive()) return reason || "healed";
      if (trips >= WATCH.trips) { guard.log("warn", `Running away: ${still} after ${WATCH.trips} more trips out; back to work anyway`); return reason; }
      guard.log("warn", `Running away: back home, but ${still}; ${mode().fleeCommand} again`); guard.tell(`Running away again: ${still}`);
      self.count++; self.last = still; state.phase = "leaving"; state.why = still; save();
    }
  }
  function threats(radius) {
    const out = guard.mobs.within(radius, hostile).map(f => f.entity);
    if (hitter && Date.now() - hitAt <= HIT_MEMORY_MS && hitter.isValid !== false && hitter.position && distSq(hitter.position, bot.entity.position) <= 24 * 24 && !out.includes(hitter)) out.unshift(hitter);
    return out.slice(0, 5);
  }
  // 2.0.2: the run-away command goes out at once. Where /rtp is instant, running first and then
  // standing still for it, as for a /home warm-up, let a strong mob kill a bot before /rtp was even
  // sent: every hit started the wait for stillness over. Sent, then kept still: an instant teleport
  // lands within a second whether the bot is hit or not, and a warm-up gets its chance.
  async function jumpNow(cmd) {
    const from = bot.entity.position.clone(), sent = Date.now();
    guard.stopMoving();
    bot.chat(cmd);
    for (;;) {
      await guard.nap(100);
      if (interrupted()) return false;
      if (distSq(from, bot.entity.position) >= FAR * FAR) { await guard.nap(QUICK.settleMs); return true; }
      if (Date.now() - sent >= (hurtAt > sent ? QUICK.hitMs : QUICK.stillMs)) return false;
      guard.stopMoving();
    }
  }
  async function leave() {
    // At once, and once more at once if a hit came before the jump (a lost command, or a warm-up the
    // hit cancelled). Not hit and still here (a cooldown?): sending it again where it stands won't
    // help, so the careful way below: get away from the mobs, stand still, send.
    const cmd = mode().fleeCommand;
    for (let q = 0; q < 2 && alive(); q++) {
      await myTurn(); if (!alive()) return false;
      const sent = Date.now();
      if (await jumpNow(cmd)) return true;
      if (!alive()) return false;
      const hit = hurtAt > sent;
      guard.log("info", `Running away: ${cmd} sent at once didn't move the bot ${hit ? `before a hit (try ${q + 1}), health ${Math.round(bot.health)}/20${hitter ? `, by ${creatures.label(bot, hitter)}` : ""}` : `within ${QUICK.stillMs / 1000} s`}`);
      if (!hit) break;
    }
    for (let i = 0; i < 8 && alive(); i++) {
      await myTurn(); if (!alive()) return false;
      if (!guard.nearHome() && state.from && distSq(state.from, bot.entity.position) >= FAR * FAR) return true;
      const from = threats(i ? 12 : 8);
      if (from.length) await guard.runFrom(from, i ? 20 : 14, i ? 8000 : 5000, interrupted);
      if (!alive()) return false;
      const sent = Date.now(), hit = () => hurtAt > sent;
      if (await lib("teleport").teleportStill(bot, mode().fleeCommand, { waitMs: 20000, minDistance: FAR, interrupted: () => interrupted() || hit() })) return true;
      if (alive() && hit()) guard.log("info", `Running away: hit while waiting for ${mode().fleeCommand} (try ${i + 1}), health ${Math.round(bot.health)}/20${hitter ? `, by ${creatures.label(bot, hitter)}` : ""}`);
      await guard.nap(500);
    }
    return false;
  }
  // Out there until it's healed and safe. Resolves to why it may go home.
  async function rest() {
    const start = Date.now();
    times = times.filter(t => start - t < REST_WINDOW); times.push(start);
    const least = (state.mob ? REST_MOB : REST)[Math.min(times.length, 4) - 1];
    guard.overrides.set(id, OWNER, { killAura: true, auraDefend: false }); guard.refresh();
    let ate = 0, moved = 0, moves = 0, told = false, healed = bot.health >= mode().fleeReturnHealth;
    const wasHurt = !healed;
    try {
      while (alive()) {
        await myTurn(); if (!alive()) return null;
        const o = mode(), t = Date.now(), rested = t - start >= least, eat = guard.shared().autoeat;
        if (guard.nearHome() && t - start > 3000) return "home";
        if (t - start >= LONGEST_REST) return "time";
        healed = bot.health >= o.fleeReturnHealth;
        const food = foodLeft(eat);
        if (rested && !healed && food === 0 && bot.food < 18) return "food";
        if (rested && healed) {
          const s = state.mob && o.fleeWatch && state.from ? guard.watch.near(state.from, WATCH.stayMs) : null;
          if (!s) return wasHurt ? "healed" : "unhurt";
          if (!told) { told = true; guard.log("info", `Running away: staying away: ${sighting(s)}`); }
        }
        if (bot.health < o.fleeHealth && justHurt() && moves < 3 && t - moved >= 15000) {
          moved = t; moves++;
          if (await jumpNow(o.fleeCommand) || !alive()) continue;   // 2.0.2: at once out here too
          const sent = Date.now();
          await lib("teleport").teleportStill(bot, o.fleeCommand, { waitMs: 15000, minDistance: FAR, interrupted: () => interrupted() || hurtAt > sent });
          continue;
        }
        if (bot.food < 20 && food !== 0 && !bot.currentWindow && t - ate >= 4000 && typeof eat?.eatNow === "function") { ate = t; try { await guard.limited(eat.eatNow(bot), 8000, "eating"); } catch {} }
        await guard.nap(1000);
      }
    } finally { if (!hold.ended()) { guard.overrides.clear(id, OWNER); guard.refresh(); } }
    return null;
  }
  function foodLeft(eat) { try { const n = eat?.foodCount?.(bot); return typeof n === "number" ? n : null; } catch { return null; } }
  const sighting = s => `a ${s.name} was seen ${Math.round(Math.sqrt(distSq(s, state.from)))} blocks from where it left ${Math.round((Date.now() - s.t) / 1000)} s ago${s.id !== id && s.by ? ` (by ${s.by})` : ""}`;

  async function goHome() {
    const cmd = mode().traceReturnCommand || "/home";
    for (let i = 1; i <= 10 && alive(); i++) {
      await myTurn(); if (!alive()) return false;
      if (guard.nearHome()) return true;
      await lib("teleport").teleportStill(bot, cmd, { waitMs: 25000, interrupted });
      if (!alive()) return false;
      if (guard.nearHome()) return true;
      if (hold.top() !== OWNER) { i--; continue; }
      if (i === 3) guard.tell(`Running away: ${cmd} didn't get the bot home 3 times; it keeps trying`);
      await guard.nap(i < 3 ? 5000 : 30000);
    }
    if (alive()) { self.problem = "couldn't get back home"; guard.tell("Running away: couldn't get back home; the job carries on from where the bot is"); }
    return false;
  }
  async function lookAround() {
    if (!state.from) return null;
    await guard.nap(WATCH.settleMs); if (!alive()) return null;
    guard.mobs.stale();
    const f = dangers(48).find(({ entity, distance }) => distance <= WATCH.radius || distSq(entity.position, state.from) <= WATCH.near ** 2);
    if (f) return `a ${creatures.label(bot, f.entity)} is still ${Math.round(f.distance)} blocks away`;
    const s = guard.watch.near(state.from, WATCH.returnMs);
    return s ? sighting(s) : null;
  }
  function finish(end) {
    const from = state?.from;
    state = null; save(); endedAt = Date.now(); tracks.clear();
    if (end && guard.nearHome()) {
      const h = `Back home after running away, health ${Math.round(bot.health)}/20`;
      guard.tell(h, "info");
      guard.log("info", `${h} (${{ healed: "healed", unhurt: "it wasn't hurt", food: "no food to heal with: getting some", time: "time", home: "back by itself" }[end] || end})`);
    }
    if (end === "food") fetchFood().finally(() => release(from)); else release(from);
  }
  function release(from) { hold.drop(OWNER); if (!guard.closed) jobs.resume(OWNER, "Running away", from); }
  async function fetchFood() {
    const eat = guard.shared().autoeat;
    if (typeof eat?.safePoint !== "function") return;
    try { await hold.asHolder(OWNER, () => guard.limited(eat.safePoint(bot, { travel: false, say: t => guard.log("info", `Running away: ${t}`) }), 120000, "getting food")); }
    catch (e) { guard.log("info", `Running away: getting food: ${e.message}`); }
  }
  // A death ends it; what comes after a death takes over the paused jobs.
  function onDeath() {
    levels = []; health = null; hitter = null; tracks.clear();
    if (!state) return null;
    if (trip) trip.over = true; running = false; state = null; save();
    guard.overrides.clear(id, OWNER);
    return () => { hold.drop(OWNER); jobs.resume(OWNER, "Running away"); };
  }
  function view() { return { active: !!state, phase: state?.phase || null, why: state?.why || null, flees: self.count, last: self.last, problem: self.problem }; }
  return self;
}
module.exports = { createFlee, createWatch };
