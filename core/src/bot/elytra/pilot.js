"use strict";
// Glides one bot. Three parts: up with a rocket; along, a rocket whenever it gets low; and down onto a place it chose,
// nose up, where wings make a slow parachute that can touch anything unharmed. On every physics tick it works out where
// its look would take it and steers round what is in the way. All the while it keeps in mind where it could land and
// how far the rockets and the elytra still carry it, and goes there in time, back if need be.
const { Vec3 } = require("vec3");
const { step, from, DEG } = require("./physics");
const { createAir } = require("../flight/air");
const { createLand } = require("./land");
const { SPARE } = require("./gear");
const TURN = 14 * DEG, TILT = 8 * DEG;       // the most it turns its head in a tick
const CLIMB = 36 * DEG, FAR_PITCH = -1 * DEG, FAST = -14 * DEG, DIVE = -30 * DEG;   // up; along, as far as it goes or faster; to get speed
const SLOW = 38 * DEG, SINK = 51 * DEG, DROP = 64 * DEG;   // over the place it lands: softly, quicker, quickest
const OVER = 28, CLEAR_BY = 12;              // blocks it wants, and needs, between itself and the land ahead
const PER_ROCKET = 420, PER_BLOCK = 7, PER_SECOND = 20;   // blocks it counts on: one rocket, one block of height, a second of wear. Really some 750, 10 and 24
const PUSH = 1.8;                            // the most a rocket moves it in a tick
const KEEP = 1;                              // rockets it doesn't plan with
const LOOK = 160, NEAR = 170, CLOSE = 34, SPOTS = 40;
const TELEPORTED = 12, PULLS = 6;
const angle = a => { a %= 2 * Math.PI; return a > Math.PI ? a - 2 * Math.PI : a < -Math.PI ? a + 2 * Math.PI : a; };
const toward = (now, want, most) => now + Math.max(-most, Math.min(most, angle(want - now)));
const yawTo = (dx, dz) => Math.atan2(-dx, -dz);

function createPilot(bot, { gear, log = () => {}, kept = () => 0, plan = null, clock = Date.now }) {
  const air = createAir(bot), land = createLand(bot, air, { kept }), stats = { flights: 0, blocks: 0, rockets: 0, saved: 0, ticks: 0, ms: 0, longest: 0 };
  let g = null, tick = 0, rocket = null, over = false, spots = [];
  const me = () => bot.entity.position, state = () => from(me(), bot.entity.velocity), flat = q => Math.hypot(q.x + 0.5 - me().x, q.z + 0.5 - me().z);

  // Where would it be: along this look for so many ticks. The tick in which it hits something, or Infinity.
  function hits(yaw, pitch, { ticks = 45, boost = 0, s = state(), start = null, low = 0 } = {}) {
    let y = start ? start.yaw : bot.entity.yaw, p = start ? start.pitch : bot.entity.pitch; const at = new Vec3(0, 0, 0);
    for (let i = 0; i < ticks; i++) {
      y = toward(y, yaw, TURN); p = toward(p, pitch, TILT);
      const a = { x: s.x, y: s.y, z: s.z }; step(s, y, p, i < boost);
      const n = Math.max(1, Math.ceil(Math.hypot(s.x - a.x, s.y - a.y, s.z - a.z) / 0.8));
      for (let k = 1; k <= n; k++) {
        at.x = a.x + (s.x - a.x) * k / n; at.y = a.y + (s.y - a.y) * k / n; at.z = a.z + (s.z - a.z) * k / n;
        if (!bot.world?.getColumn?.(Math.floor(at.x) >> 4, Math.floor(at.z) >> 4)) { if (i < 18) return i; return Infinity; }   // not shown yet: only what is close matters
        if (!air.fits(at) || low && !air.fits(at.offset(0, -low, 0))) return i;
      }
      // The server reckons with the whole push of a rocket before the bot does, and hurts it when that ends in a wall.
      if (i < boost) for (const f of [0.9, PUSH]) { const c = Math.cos(p) * f; at.x = s.x - Math.sin(y) * c; at.y = s.y + Math.sin(p) * f; at.z = s.z - Math.cos(y) * c; if (!air.fits(at)) return i; }
    }
    return Infinity;
  }
  // From this place, the way up that turns least away from there: { yaw, pitch } or null. It opens its wings right after
  // the jump, floats while the server lets the rocket off, and then goes up steeply.
  function wayUp(p, goal) {
    air.fresh();
    for (let y = 0; y < 5; y++) if (!air.fits(p.offset(0, y, 0))) return null;
    const want = yawTo(goal.x - p.x, goal.z - p.z);
    for (const pitch of [48, 62, 80]) for (const turn of [0, 25, -25, 50, -50, 80, -80, 120, -120, 180]) {
      const yaw = want + turn * DEG, start = { yaw, pitch: pitch * DEG };
      if (![0.8, 2.2].every(h => hits(yaw, pitch * DEG, { s: { x: p.x, y: p.y + h, z: p.z, vx: 0, vy: 0, vz: 0 }, start, boost: 24, ticks: 44 }) === Infinity)) continue;
      // And a little beside that: rockets don't all burn equally long.
      if ([0.8, -0.8].every(o => hits(yaw, pitch * DEG, { s: { x: p.x - Math.cos(yaw) * o, y: p.y + 2.2, z: p.z + Math.sin(yaw) * o, vx: 0, vy: 0, vz: 0 }, start, boost: 21, ticks: 30 }) === Infinity)) return { yaw, pitch: pitch * DEG };
    }
    return null;
  }

  const range = (y = me().y) => Math.min(Math.max(0, gear.rockets() - KEEP) * PER_ROCKET + Math.max(0, y - (g?.ground ?? 63) - 10) * PER_BLOCK, Math.max(0, gear.wearLeft() - SPARE * 2) * PER_SECOND);

  // ---- rockets ----
  const burning = () => !!rocket && !!bot.entities[rocket.id];
  function fire() {
    if (!g || burning() || tick - g.fired < 25 || bot.usingHeldItem || bot.currentWindow || !gear.holdRocket()) return false;
    if (g.asked) { g.asked = false; if (++g.missed >= 4) finishAt("its rockets don't go off"); }   // the one before never came
    bot.activateItem(); bot.usingHeldItem = false; g.fired = tick; g.asked = true; return true;
  }
  bot.on("usedFirework", id => { rocket = { id, at: tick }; stats.rockets++; if (g) { g.asked = false; g.missed = 0; g.open = true; g.used++; } });
  // The wings, as the server has them. It says so with bit 0x80 of the bot's own flags.
  bot._client.on("entity_metadata", p => { if (!g || p.entityId !== bot.entity?.id) return; const f = p.metadata?.find(m => m.key === 0); if (f && f.value & 0x80) g.open = true; else if (f && g.open && tick - g.opened > 20) g.shut = true; });
  function openWings() {
    g.opened = tick; g.tries = (g.tries || 0) + 1; g.shut = false;
    bot._client.write("entity_action", { entityId: bot.entity.id, actionId: "start_fall_flying", jumpBoost: 0 });
    bot.entity.elytraFlying = true; bot.setControlState("jump", false);
  }

  // ---- the flight ----
  // fly(to, { within, stop, up }) -> { flew, why }: takes off from where it stands and comes down near `to`, or before that.
  function fly(to, { stop = () => false, up, away = 0 } = {}) {
    if (g || !bot.entity) return Promise.resolve({ flew: false, why: "it is in the air already" });
    try { bot.clearControlStates(); } catch {}
    return begin({ phase: "jump", to, stop, up, away });
  }
  function begin(o) {
    const p = me(); spots = o.up ? [{ x: Math.floor(p.x), y: Math.floor(p.y + 1e-3), z: Math.floor(p.z), poor: 150 }] : [];   // where it takes off it can land again, if it has to
    bot.torikFlying = true; stats.flights++;
    return new Promise(done => { g = { fired: -99, opened: -99, missed: 0, used: 0, way: 0, pulls: 0, at: tick, start: me().clone(), last: me().clone(), climbing: true, ground: land.top(me().x, me().z)?.y ?? 63, done, looks: 0, ...o }; if (!Number.isFinite(g.ground)) g.ground = 63; });
  }
  function end(why = null) {
    if (!g) return; const f = g, p = bot.entity?.position; g = null; bot.torikFlying = false; bot.fireworkRocketDuration = 0; rocket = null;
    const far = p ? Math.hypot(p.x - f.start.x, p.z - f.start.z) : 0; stats.blocks += f.way;
    try { if (!over) bot.clearControlStates(); } catch {}
    f.done({ flew: far > 24, why: why || f.why || null, blocks: Math.round(f.way), far: Math.round(far), rockets: f.used, seconds: Math.round((tick - f.at) / 20), pulls: f.pulls });
  }
  // From now on it only comes down: at the place it knows that is nearest, or nearest to where it was going.
  function finishAt(why) { if (!g || g.phase === "down") return; g.why ||= why; g.phase = "down"; g.spot = null; }
  const reach = s => flat(s) * 1.25 + 45;
  function remember() {
    // Three places a tick or so, under it and ahead to both sides; good ones are kept.
    const v = bot.entity.velocity, l = Math.hypot(v.x, v.z) || 1, d = [0, 30, 60, 90][g.looks++ % 4], side = (Math.random() - 0.5) * 60;
    const s = land.spot(me().x + v.x / l * d - v.z / l * side, me().z + v.z / l * d + v.x / l * side);
    if (s && !spots.some(o => Math.hypot(o.x - s.x, o.z - s.z) < 10)) { spots.push(s); if (spots.length > SPOTS) spots.shift(); }
  }
  const best = of => { const by = s => of(s) + (s.poor || 0); return spots.reduce((a, b) => !a || by(b) < by(a) ? b : a, null); };
  const toGoal = s => g.to ? Math.hypot(s.x - g.to.x, s.z - g.to.z) : flat(s);
  // Can it still get where it's going? If not: the last place on the way it can still reach.
  function inTime() {
    const r = range(), d = g.to ? flat(g.to) : 0; if (r > d * 1.1 + 60) return;
    const open = spots.filter(s => r > reach(s)), slack = Math.max(-Infinity, ...open.map(s => r - reach(s)));
    if (slack > 50) return;
    const s = open.reduce((a, b) => !a || toGoal(b) < toGoal(a) ? b : a, null) || best(flat);
    if (!s) return;   // nothing seen yet: on, as far as it goes
    g.why = gear.wearLeft() - SPARE * 2 < 40 ? "its elytra is nearly worn out" : "it is running out of rockets"; g.phase = "down"; g.spot = s;
  }
  // Near the goal: where exactly to come down. The one from which there is a way on foot goes first.
  async function choose() {
    if (g.choosing) return; const f = g; f.choosing = true;
    try {
      const list = await land.near(f.to.x, f.to.z, { from: f.away + (f.none || 0) * 72, to: f.away + ((f.none || 0) + 1) * 72, max: 4, stop: () => g !== f });
      if (g !== f) return; if (!list.length) { f.none = (f.none || 0) + 1; return; }
      let first = null;
      for (const s of list) { if (!plan) break; const w = await plan(s, f.to).catch(() => null); if (g !== f) return; if (w?.whole) { first = s; break; } }
      if (f.phase === "along") { f.phase = "down"; f.spot = first || list[0]; }
    } catch {} finally { setTimeout(() => { f.choosing = false; }, 1500).unref?.(); }
  }

  function look(yaw, pitch) {
    const e = bot.entity; bot.look(toward(e.yaw, yaw, TURN), toward(e.pitch, pitch, TILT), true)?.catch?.(() => {});
  }
  // Something in the way of where it wants to look: the nearest other way that is clear, else slow down.
  function steer(yaw, pitch, low = 0) {
    if (hits(yaw, pitch, { boost: burning() ? 25 : 0, low }) === Infinity) return look(yaw, pitch);
    let most = -1, pick = null;
    for (const p of [pitch, 30 * DEG, SLOW]) for (const t of [0, 25, -25, 50, -50, 90, -90, 135, -135, 180]) {
      const h = hits(yaw + t * DEG, p, { boost: burning() ? 25 : 0 }); if (h === Infinity) { g.dodged = tick; return look(yaw + t * DEG, p); }
      if (h > most) { most = h; pick = [yaw + t * DEG, p]; }
    }
    if (!burning() && gear.rockets() && hits(yaw, 60 * DEG, { boost: 24 }) === Infinity) fire();
    look(pick[0], most < 12 ? SLOW : pick[1]);
  }
  function along() {
    const e = bot.entity, d = flat(g.to), yaw = yawTo(g.to.x + 0.5 - me().x, g.to.z + 0.5 - me().z), y = me().y;
    if (tick % 5 === 0) remember();
    if (tick % 10 === 0) {
      const a = land.ahead(me(), yaw, LOOK), here = land.top(me().x, me().z);
      // Land it can't see may be higher than what it sees.
      g.high = Math.max(Number.isFinite(a.high) ? a.high : 0, a.shown < 90 ? Math.max(g.high ?? 0, 90) : -Infinity); if (here && Number.isFinite(here.y)) g.ground = here.y;
      inTime(); if (g.phase !== "along") return;
      if (d < NEAR && land.top(g.to.x, g.to.z)) choose();
      if (d < 60 && g.none >= 3) { g.picky = true; return finishAt("there is no good place to land by the goal"); }
    }
    const glides = (y - g.high - CLEAR_BY) * 8.5 > d, floor = (g.high ?? y) + (glides ? CLEAR_BY : OVER);
    if (burning()) { g.climbing = true; return steer(yaw, y > floor + 60 ? 5 * DEG : CLIMB); }
    if (g.climbing && e.velocity.y > 0.6) return steer(yaw, CLIMB);
    g.climbing = false; if (y < floor) fire();
    // Level as soon as it has speed; nose further down where there is height and rockets to spare.
    const room = y - floor, fast = range() > d * 2.5 && room > 0, want = fast && room > 15 && Math.hypot(e.velocity.x, e.velocity.z) < 1.3 ? DIVE : fast ? FAST : FAR_PITCH;
    steer(yaw, toward(e.pitch, want, 4 * DEG), 3);
  }
  function down() {
    const p = me();
    if (tick % 4 === 0) remember();
    if (!g.spot) g.spot = best(g.stopping || !g.to ? flat : g.picky ? s => toGoal(s) + (range() > reach(s) + 100 ? flat(s) / 4 : 9999) : s => flat(s) + toGoal(s) / 4);
    const s = g.spot, e = bot.entity, d = s ? flat(s) : 0, low = s ? p.y - s.y : p.y - (land.top(p.x, p.z)?.y ?? -Infinity);
    const yaw = s ? yawTo(s.x + 0.5 - p.x, s.z + 0.5 - p.z) : e.yaw;
    if (s && d > CLOSE) {
      // Not there yet. High enough to glide there? Else a rocket.
      if (tick % 10 === 0 || g.high === undefined) { const a = land.ahead(p, yaw, Math.min(LOOK, d)); g.high = Number.isFinite(a.high) ? a.high : s.y; }
      if (burning()) return steer(yaw, CLIMB);
      if (e.velocity.y > 0.6) return steer(yaw, e.pitch);
      if (p.y < g.high + CLEAR_BY || low < d / 8 + 8) fire();
      // Too high: nose down, to be some 20 blocks over it when it gets there.
      const slope = Math.atan2(Math.min(low, p.y - g.high) - 22, Math.max(1, d - CLOSE)), want = slope > 0.12 ? -Math.min(30 * DEG, slope) : FAR_PITCH;
      return steer(yaw, toward(e.pitch, want, 4 * DEG), 1);
    }
    if (!s && !burning()) {
      // Nowhere known. Over nothing or water: on, looking for land; a rocket keeps it up.
      const u = land.top(p.x, p.z); if (!u || u.y === -Infinity || u.kind === 3 || u.kind === 4) { if (p.y < Math.max(g.ground, 0) + 30 || e.velocity.y < -0.4) fire(); return steer(g.to ? yawTo(g.to.x - p.x, g.to.z - p.z) : e.yaw, e.velocity.y > 0.1 ? e.pitch : 4 * DEG); }
    }
    if (burning()) return steer(yaw, 60 * DEG);
    // Over it: slowly down, turning round the spot.
    look(d > 2.5 || !s ? yaw : e.yaw + 10 * DEG, low > 45 ? DROP : low > 14 ? SINK : SLOW);
  }

  function onTick() {
    tick++; const e = bot.entity; if (!g || !e?.position) return;
    const began = performance.now();
    try {
      const p = e.position; g.way += p.distanceTo(g.last); g.last = p.clone(); air.fresh();
      bot.fireworkRocketDuration = burning() ? 2 : 0;   // it pulls exactly as long as the server has it
      if (g.phase === "jump") {
        bot.look(g.up.yaw, g.flat ? 25 * DEG : g.up.pitch, true)?.catch?.(() => {});   // before the rocket: it pushes where the bot looks, from the first moment on
        if (tick - g.at > 60) return end("it couldn't jump");
        if (e.onGround) { bot.setControlState("jump", true); g.air = 0; return; }
        if (++g.air < 2) return;
        openWings(); fire(); g.phase = "up"; g.upAt = tick; return;   // both at once: it is back on the ground within half a second
      }
      if (e.onGround || e.isInWater || e.isInLava) {
        // Down again before the server's answer came: once more, less steep, which keeps it up longer.
        if (g.phase === "up" && me().y < g.start.y + 2 && !e.isInWater && !e.isInLava && (g.jumps = (g.jumps || 0) + 1) < 3) { g.phase = "jump"; g.at = tick; g.fired = -99; g.asked = false; g.had = g.used; if (hits(g.up.yaw, 25 * DEG, { boost: 8, ticks: 14 }) === Infinity) g.flat = true; return; }
        if (g.phase === "up" && tick - g.upAt < 60 && !g.open) g.why = "the server didn't let it open its wings";
        if (e.isInWater || e.isInLava || tick - g.opened > 5) return end();
      }
      if (g.opens === tick) openWings();   // not at once in a fall: Combat's NoFall may just have said "on the ground"
      // The server took a moment to see the wings, or shut them.
      if (!g.open && tick - g.opened <= 30) e.elytraFlying = true;
      if ((!e.elytraFlying || g.shut || !g.open && tick - g.opened > 30) && !e.onGround) { if (!gear.open()) return end("its elytra is worn out"); if (g.tries >= 12) return end("the server keeps shutting its wings"); if (tick - g.opened > 8) openWings(); }
      if (g.stop?.() && !g.stopping) { g.stopping = true; g.spot = null; if (g.phase !== "down") finishAt("stopped"); }
      if (g.phase === "up") {
        if (g.used === (g.had || 0) && !burning()) { fire(); if (tick - g.upAt > 70) finishAt("its first rocket didn't go off"); return; }
        look(g.up.yaw, burning() ? g.up.pitch : Math.min(g.up.pitch, CLIMB));
        if (!burning()) { g.phase = "along"; g.climbing = true; }
        return;
      }
      if (g.phase === "along") along(); else down();
    } catch (err) { if (!g?.failed) { if (g) g.failed = true; log("warn", `Elytra: ${err.message}`); } }
    finally { const took = performance.now() - began; stats.ticks++; stats.ms += took; if (took > stats.longest) stats.longest = took; }
  }
  bot.on("physicsTick", onTick);
  bot.on("forcedMove", () => {
    if (!g) return; const d = g.last.distanceTo(me()); g.last = me().clone();
    if (d > TELEPORTED && g.phase !== "jump") return end("it was teleported away");
    if (g.phase !== "jump" && ++g.pulls >= PULLS) finishAt("the server keeps pulling it back");
  });
  bot.on("death", () => end("it died")); bot._client.on("respawn", () => end("it ended up in another world"));
  bot.once("end", () => { over = true; end("the connection ended"); });

  return { fly, wayUp, hits, range, land, air, stats, get flying() { return !!g; }, get phase() { return g?.phase || null; }, get open() { return !!g?.open; },
    // Comes down now, at the nearest good place.
    stop() { if (g) { g.stop = () => true; } },
    // In mid-fall: opens the wings and lands. With its wings open already: takes over.
    save() { if (g) return null; stats.saved++; stats.flights--; const gliding = !!bot.entity.elytraFlying, p = begin({ phase: "down", why: "saved from a fall", to: null, open: gliding }); g.opened = tick; if (!gliding) g.opens = tick + 2; bot.entity.elytraFlying = true; return p; } };
}
module.exports = { createPilot, PER_ROCKET, KEEP };
