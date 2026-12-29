"use strict";
// Flies one bot. On every physics tick the bot either flies along its points, hovers, or (on foot)
// is watched for a fall that would kill it. Flying only ever helps: every walk also works without it.
const { Vec3 } = require("vec3");
const { createAir } = require("./air");
const { plan, heuristic, isEnd, place } = require("./plan");
const TICKS = 20;
const HOP = 0.06, HOP_AFTER = 2.4;   // the game forgets how far a player has fallen when it rises, however little
const STANDS = 12, SUPPORT = 5, FAR_STAND = 96;
const TELEPORTED = 10;               // a move by the server of more blocks than this is a teleport, not a pull-back
const sleep = ms => new Promise(r => setTimeout(r, ms));

function createPilot(bot, { permit, log = () => {}, tell = () => {}, walker = null, combat = () => null, homeCommand = () => "/home", ready = () => true, clock = () => Date.now() }) {
  const air = createAir(bot), id = () => bot.torikId ?? bot.username;
  let fly = null;           // { how, speed, wet, points, i, done, sunk, pulls, lost, last }
  let abilities = 0, asked = 0, askedWhy = null;
  let stands = [], cell = "", peak = null, inLava = 0, cushionUntil = null, graceUntil = 0, saving = false, complained = 0, over = false, stood = false;
  const pilot = { air, get ready() { return !!ready(); }, get arrived() { return stood && !!ready(); }, get flying() { return !!fly; }, get saving() { return saving; }, get how() { return fly?.how || null; }, pulls: 0, saved: 0 };
  const me = () => bot.entity?.position;
  const world = () => String(bot.game?.dimension || "");
  const mayfly = () => (abilities & 4) !== 0;
  // stood: it has been on solid ground in this world since it came in. Before that, while it logs in, a
  // server often holds a bot in an empty waiting world, where it seems to fall into the void.
  const elsewhere = () => { stood = false; peak = null; cell = ""; };

  // ---- what the server says ----
  function onAbilities(p) {
    abilities = Number(p?.flags) || 0; if (askedWhy) asked = 0;
    if (mayfly()) { if (askedWhy) { permit.commandIs(true); askedWhy = null; } if (fly && fly.how !== "ability") { fly.how = "ability"; press(true); } return; }
    if (fly?.how !== "ability") return;
    // Taken away in the air.
    if (permit.choice() === "try" && permit.plain() === "yes") { fly.how = "plain"; fly.speed = Math.min(fly.speed, permit.speed("plain")); return; }
    fly.lost = true; settle("lost");
  }
  // The jump key pressed twice: the server lets a bot that may fly do so from here on.
  const press = on => { try { bot._client.write("abilities", { flags: on ? 2 : 0, flyingSpeed: 0.05, walkingSpeed: 0.1 }); } catch {} };

  // cushionUntil: just joined, perhaps in the air. graceUntil: a flight of its own just ended in the air.
  // How this bot may fly now, or null. guess: it dies otherwise, so not having tried yet is no reason not to.
  function how({ guess = false } = {}) {
    const c = permit.choice();
    if (c === "off" || !ready() || !permit.includes(id()) || !bot.entity || bot.vehicle || combat()?.isFlying?.(id())) return null;
    if (mayfly()) return "ability";
    if (permit.command() === "yes" && !require("../../shared/commands").missing(bot, "/fly") && clock() - asked > 60000) return "command";
    if (c === "try" && (permit.plain() === "yes" || (guess && permit.plain() === "unknown"))) return "plain";
    return null;
  }
  // /fly switches it on and off, so it is only sent while the bot can't fly, and after no answer not for a minute.
  async function askFly(why, ms = 3000) {
    if (mayfly()) return true;
    if (clock() - asked < 60000) return false;   // asked just now, no answer yet
    asked = clock(); askedWhy = why;
    const commands = require("../../shared/commands");
    commands.send(bot, "/fly");
    for (const end = Date.now() + ms; Date.now() < end && !over;) { if (mayfly()) return true; if (commands.missing(bot, "/fly")) break; await sleep(50); }
    askedWhy = null;
    return mayfly();
  }

  // ---- in the air ----
  async function takeoff(way, { wet = false } = {}) {
    if (fly) return true;
    if (way === "command" && !await askFly("fly")) return false;
    if (!bot.entity || over) return false;
    if (!fly) start(way === "command" ? "ability" : way, wet);
    return true;
  }
  function start(way, wet) {
    try { bot.clearControlStates(); } catch {}
    fly = { how: way, speed: permit.speed(way), wet, points: null, i: 0, done: null, sunk: 0, pulls: 0, lost: false, last: me().clone() };
    bot.torikFlying = true;
    if (way === "ability") press(true);
  }
  function settle(result) { if (!fly) return; const d = fly.done; fly.done = null; fly.points = null; if (d) d(result); }
  // Along the points: "arrived" · "blocked" · "pulled" · "moved" (teleported) · "lost" (may not fly any more) · "stopped" · "ended".
  function go(points, { speed } = {}) {
    if (!fly) return Promise.resolve("ended");
    settle("stopped");
    if (fly.lost && !fly.landing) return Promise.resolve("lost");
    const first = points[0];
    fly.points = first && first.distanceTo(me()) < 1e-3 ? points.slice(1) : points; fly.i = 0; fly.pace = speed || null;
    if (!fly.points.length) { fly.points = null; return Promise.resolve("arrived"); }
    return new Promise(done => { fly.done = done; });
  }
  function step() {
    const p = me(); air.fresh();
    bot.entity.velocity.set(0, 0, 0); bot.entity.onGround = false;
    if (combat()?.isFlying?.(id())) return leave("ended");   // the Flight switch of Combat & safety took over
    if (!fly.points) { fly.last = p.clone(); return; }
    let left = (fly.pace || fly.speed) / TICKS;
    const next = p.clone(), low = p.y;
    while (left > 1e-6 && fly.i < fly.points.length) {
      const t = fly.points[fly.i], d = t.minus(next), n = d.norm();
      if (d.y < 0 && fly.sunk + Math.min(n, left) * (-d.y / (n || 1)) > HOP_AFTER) {
        // Before it has sunk far enough to hurt itself: up a little.
        if (next.y === p.y) { next.y += HOP; fly.sunk = 0; }
        break;
      }
      if (n <= left) { next.x = t.x; next.y = t.y; next.z = t.z; left -= n; fly.sunk = d.y > 0 ? 0 : fly.sunk - d.y; fly.i++; }
      else { const s = left / n; next.x += d.x * s; next.y += d.y * s; next.z += d.z * s; left = 0; fly.sunk = d.y > 0 ? 0 : fly.sunk - d.y * s; }
    }
    if (!air.fits(next, { wet: fly.wet })) { settle("blocked"); return; }
    if (next.y > low) fly.sunk = 0;
    const dx = next.x - p.x, dz = next.z - p.z;
    if (dx * dx + dz * dz > 0.01) { try { bot.look(Math.atan2(-dx, -dz), 0, true)?.catch?.(() => {}); } catch {} }
    p.x = next.x; p.y = next.y; p.z = next.z; fly.last = p.clone();
    if (fly.i >= fly.points.length) settle("arrived");
  }
  // Out of flight, right where it is.
  function leave(result = "stopped") {
    if (!fly) return;
    const f = fly; settle(result); fly = null; bot.torikFlying = false;
    if (f.how === "ability" && !over) press(false);
    peak = me()?.y ?? null; cell = "";
  }
  async function touchdown() {
    if (!fly) return;
    leave("arrived");
    for (const end = Date.now() + 1500; Date.now() < end && bot.entity && !bot.entity.onGround && !over;) await sleep(50);
  }

  // ---- down again ----
  const centre = (x, y, z) => new Vec3(Math.floor(x) + 0.5, y, Math.floor(z) + 0.5);
  function straightDown() {
    const p = me(), u = air.under(p); if (u.kind !== "ground") return null;
    const x = Math.floor(p.x), z = Math.floor(p.z);
    if (Number.isInteger(u.y) && air.landable(x, u.y, z) && kept(x, u.y, z) < 40) {
      const top = centre(x, p.y, z), floor = centre(x, u.y, z);
      if (air.open(p, top, { wet: fly?.wet }) && air.open(top, floor)) return [top, floor];
    }
    return null;
  }
  const kept = (x, y, z) => { const rules = bot.pathfinder?.movements?.exclusionAreasStep || []; let c = 0; for (const r of rules) { try { c += Number(r({ position: new Vec3(x, y, z), name: "air", type: 0, shapes: [] })) || 0; } catch {} } return c; };
  const anywhere = from => ({ heuristic: p => 0.2 * Math.hypot(p.x - from.x, p.z - from.z), isEnd: () => true });
  let landing = null;
  // The nearest place to stand, and down onto it. One landing at a time; true when it stands.
  function land() { return landing ||= down().finally(() => { landing = null; }); }
  async function down() {
    if (!fly) return true;
    fly.landing = true;
    for (let tries = 0; fly && tries < 8 && !over; tries++) {
      let way = straightDown();
      if (!way) { const r = await plan({ air, from: me(), goal: anywhere(me()), over: true, rule: kept, stop: () => !fly || over }); if (r.end === "goal") way = r.points; }
      if (!fly) break;
      if (!way) {
        const u = air.under(me());
        if (u.kind === "ground" || u.kind === "water") { await go([me().clone(), new Vec3(me().x, u.y, me().z)]); return touchdown().then(() => true); }
        if (await noGround()) return true;
        continue;
      }
      const r = await go(way);
      if (r === "arrived") { await touchdown(); return true; }
      if (r === "ended" || r === "moved" || r === "stopped") break;
    }
    if (fly) leave();
    graceUntil = clock() + 10000;
    return !!bot.entity?.onGround;
  }
  // Nothing to stand on anywhere near: hover, and ask for the way home.
  let sentHome = 0;
  async function noGround() {
    if (clock() - sentHome > 60000) { sentHome = clock(); const c = homeCommand(); log("warn", `Flying: nothing to land on here, so it hovers and sends ${c}`); require("../../shared/commands").send(bot, c); }
    for (const end = Date.now() + 8000; Date.now() < end && fly && !over;) await sleep(100);
    return !fly;
  }

  // ---- saving its life ----
  // Where it stood last, newest first: the blocks it can go back to.
  function remember() {
    const p = me(), x = Math.floor(p.x), y = Math.floor(p.y + 1e-3), z = Math.floor(p.z), k = `${x},${y},${z}`;
    if (k === cell) return;
    cell = k; air.fresh();
    if (!air.landable(x, y, z)) return;
    let around = 0; for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) if ((a || b) && air.kind(x + a, y - 1, z + b) === 1) around++;
    stands = stands.filter(s => s.k !== k); stands.unshift({ k, x, y, z, around, world: world() }); stands.length = Math.min(stands.length, STANDS);
  }
  function back() {
    const p = me(), here = stands.filter(s => s.world === world() && Math.hypot(s.x - p.x, s.z - p.z) < FAR_STAND && air.landable(s.x, s.y, s.z));
    return [...here.filter(s => s.around >= SUPPORT), ...here.filter(s => s.around < SUPPORT)];
  }
  function wayBack(s) {
    const p = me(), wet = { wet: true };
    for (const lift of [0.2, 1.2, 3, 6]) {
      const y = Math.max(p.y, s.y + lift), up = new Vec3(p.x, y, p.z), above = centre(s.x, y, s.z), on = centre(s.x, s.y, s.z);
      if (air.open(p, up, wet) && air.open(up, above, wet) && air.open(above, on, wet)) return [up, above, on];
    }
    return null;
  }
  // Every tick on foot. A fall is let be until it would kill: then the bot flies back to where it stood.
  function watch() {
    const e = bot.entity, p = e.position;
    if (!ready()) { inLava = 0; cushionUntil = null; peak = e.onGround || peak === null ? p.y : Math.max(peak, p.y); return; }
    if (e.isInLava) { if (++inLava >= 3) return danger("lava"); } else inLava = 0;
    if (e.onGround || e.isInWater || e.elytraFlying || bot.vehicle) { peak = p.y; if (e.onGround) { stood = true; cushionUntil = graceUntil = 0; remember(); } return; }
    if (peak === null || p.y > peak) peak = p.y;
    const fallen = peak - p.y;
    if (fallen < 3 || e.velocity.y > -0.3) return;
    air.fresh();
    const u = air.under(p);
    if (u.kind === "void") return stood && (fallen >= 5 || p.y < air.bottom()) ? danger("void") : undefined;
    if (u.kind === "lava") return danger("lava");
    if (u.kind !== "ground") return;
    const hurt = Math.ceil(peak - u.y - 3), kills = hurt >= (bot.health ?? 20), soft = !kills && hurt > 0 && (clock() < graceUntil || (clock() < cushionUntil && !!how()));
    if (!soft && (!kills || combat()?.hasNoFall?.(id()))) return;
    danger(soft ? "end of a flight" : "deadly fall");
  }
  function danger(what) {
    if (saving || bot.isAlive === false || (bot.health ?? 20) <= 0) return;
    const way = how({ guess: true });
    if (!way && (what !== "end of a flight" || clock() >= graceUntil)) { if (clock() - complained > 30000) { complained = clock(); log("warn", `${what === "void" ? "Falling into the void" : what === "lava" ? "In or above lava" : "A deadly fall"}: can't fly out of it, ${permit.choice() === "off" ? "flying is switched off" : "flying isn't known to be allowed on this server"}`); } return; }
    save(what, way || "plain").catch(e => log("warn", `Flying to safety failed: ${e.message}`)).finally(() => { saving = false; });
  }
  async function save(what, way) {
    saving = true;
    // Whatever moves the bot stops; its job tries again once it stands.
    walker?.halt();
    try { bot.stopDigging?.(); } catch {}
    const guess = way === "plain" && permit.plain() === "unknown", from = me().clone();
    if (way === "command") { askFly("save"); way = "ability"; }   // no time to wait for the answer
    start(way, true);
    let ok = false;
    for (let tries = 0; fly && tries < 12 && !over && bot.isAlive !== false; tries++) {
      let points = null;
      if (what !== "end of a flight") for (const s of back()) if ((points = wayBack(s))) break;
      if (!points) {
        // No straight way back: up while there is room, then the search finds one.
        const u = air.under(me());
        if (u.kind === "void" && me().y < air.bottom() + 2) await go([me().clone(), new Vec3(me().x, Math.max(air.bottom() + 2, me().y + 4), me().z)]);
        fly && (fly.wet = !!bot.entity.isInLava);
        ok = await land(); break;
      }
      const r = await go(points);
      if (r === "arrived") { await touchdown(); ok = true; break; }
      if (r === "ended" || r === "moved") break;
      if (r === "lost") fly.lost = false;   // it dies if it stops now
      if (fly && fly.pulls >= 5) break;
    }
    if (fly) leave();
    const p = me();
    if (ok) {
      pilot.saved++;
      const text = what === "void" ? "Fell into the void and flew back up" : what === "lava" ? "Got out of lava by flying" : what === "deadly fall" ? "Broke a deadly fall by flying" : "Flight ended in the air; came down safely";
      log("info", `${text}${p ? ` (from height ${Math.round(from.y)} to ${Math.round(p.y)})` : ""}${guess ? "; flying had not been tried on this server before" : ""}`); if (what !== "end of a flight") tell(`${text}.`, "info");
    } else log("warn", `${what === "void" ? "Fell into the void" : what}: flying didn't save it`);
    return ok;
  }

  // ---- events ----
  const onTick = () => { if (!bot.entity) return; if (cushionUntil === null && ready()) cushionUntil = clock() + 30000; if (fly) step(); else watch(); };
  function onForced() {
    const p = me(); if (!p) return;
    const was = fly?.last; peak = p.y; cell = "";
    if (!fly) return;
    const d = was ? was.distanceTo(p) : 0;
    if (d > TELEPORTED || !was) { fly.sunk = 0; const f = fly; leave("moved"); if (f.how === "plain") graceUntil = clock() + 10000; return; }
    fly.last = p.clone(); fly.sunk = 0; fly.pulls++; pilot.pulls++; permit.pulledBack(fly.how); pilot.onPull?.(fly.how);
    settle("pulled");
  }
  const onDeath = () => { if (fly) leave("ended"); peak = null; stands = []; };
  const onEnd = () => { over = true; if (fly) { settle("ended"); fly = null; bot.torikFlying = false; } };
  bot._client.on("abilities", onAbilities); bot._client.on("respawn", elsewhere); bot._client.on("login", elsewhere);
  bot.on("physicsTick", onTick); bot.on("forcedMove", onForced); bot.on("death", onDeath); bot.once("end", onEnd);

  Object.assign(pilot, { may: how, mayfly, askFly, takeoff, go, land, leave, touchdown, kept, place, heuristic, isEnd, hover: () => settle("stopped"), landingNow: () => landing, get over() { return over; } });
  return pilot;
}
module.exports = { createPilot };
