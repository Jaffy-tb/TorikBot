"use strict";
// Flies one bot. On every physics tick the bot either flies along its points, hovers, or (on foot)
// is watched for a fall that would kill it. Flying only ever helps: every walk also works without it.
const { Vec3 } = require("vec3");
const { createAir } = require("./air");
const { plan, heuristic, isEnd, place } = require("./plan");
const TICKS = 20;
const HOP = 0.06, HOP_AFTER = 2.4;   // the game forgets how far a player has fallen when it rises, however little
const STANDS = 12, SUPPORT = 5, FAR_STAND = 96;
const AGAIN_MS = 10 * 60000, SAME = 4, LEDGE_REACH = 24;   // saved again this soon, having stood this near: the same ledge
const HOVER_MS = 5 * 60000;            // how long it waits for a way home over nothing
const TELEPORTED = 10;               // a move by the server of more blocks than this is a teleport, not a pull-back
const sleep = ms => new Promise(r => setTimeout(r, ms));

function createPilot(bot, { permit, log = () => {}, tell = () => {}, walker = null, combat = () => null, homeCommand = () => "/home", ready = () => true, clock = () => Date.now() }) {
  const air = createAir(bot), id = () => bot.torikId ?? bot.username;
  let fly = null;           // { how, speed, wet, points, i, done, sunk, pulls, lost, last }
  let led = null;           // the next steps of its route when it left the ground
  let abilities = 0, asked = 0, askedWhy = null;
  let stands = [], cell = "", peak = null, inLava = 0, cushionUntil = null, graceUntil = 0, saving = false, taken = false, complained = 0, over = false, stood = false, left = null, toldFall = -Infinity, movedAt = -Infinity;
  const pilot = { air, get ready() { return !!ready(); }, get arrived() { return stood && !!ready(); }, get flying() { return !!fly; }, get saving() { return saving; }, get how() { return fly?.how || null; }, pulls: 0, saved: 0 };
  const me = () => bot.entity?.position;
  const world = () => String(bot.game?.dimension || "");
  const mayfly = () => (abilities & 4) !== 0;
  // stood: it has been on solid ground in this world since it came in. Before that, while it logs in, a
  // server often holds a bot in an empty waiting world, where it seems to fall into the void.
  const elsewhere = () => { stood = false; peak = null; cell = ""; if (fly) { if (saving) taken = true; leave("moved"); } };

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
  // rescue: to save itself; else to get around, which may be for fewer bots.
  function how({ guess = false, rescue = false } = {}) {
    const c = permit.choice();
    if (c === "off" || !ready() || !(rescue ? permit.rescues(id()) : permit.trips(id())) || !bot.entity || bot.vehicle || combat()?.isFlying?.(id())) return null;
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
    // Holding still means exactly still, whoever presses keys: a server calls a teleport off for a bot that moves.
    if (!fly.points) { p.x = fly.last.x; p.y = fly.last.y; p.z = fly.last.z; if (Object.values(bot.controlState || {}).some(Boolean)) { try { bot.clearControlStates(); } catch {} } return; }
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
  // To the nearest of these; any place to stand on the way will do, unless only these count.
  const toward = (list, exact) => { const keys = new Set(list.map(s => `${s.x},${s.y},${s.z}`)); return { heuristic: p => { let d = Infinity; for (const s of list) d = Math.min(d, Math.hypot(p.x - s.x, p.y - s.y, p.z - s.z)); return d; }, isEnd: p => !exact || keys.has(`${p.x},${p.y},${p.z}`) }; };
  let landing = null, shun = null;   // shun(spot): not there, it has only just fallen from it
  // The nearest place to stand, and down onto it. One landing at a time; true when it stands.
  function land() { return landing ||= down().finally(() => { landing = null; }); }
  async function down() {
    if (!fly) return true;
    fly.landing = true;
    const since = clock(); let bare = 0;   // until then: nothing around, as just seen
    for (let tries = 0; fly && tries < 8 && !over; tries++) {
      let way = straightDown();
      if (!way) {
        const near = clock() < bare ? [] : await air.spots(me(), 60, s => kept(s.x, s.y, s.z) < 40 && !shun?.(s), () => !fly || over);   // none: no need to look for a way
        if (!fly) break;
        if (!near.length && clock() >= bare) bare = clock() + 10000;
        const r = near.length ? await plan({ air, from: me(), goal: toward(near, !!shun), over: true, urgent: saving, rule: kept, stop: () => !fly || over }) : null; if (r?.end === "goal") way = r.points;
      }
      if (!fly) break;
      if (!way) {
        const u = air.under(me());
        if (u.kind === "ground" || u.kind === "water") { await go([me().clone(), new Vec3(me().x, u.y, me().z)]); return touchdown().then(() => true); }
        if (await noGround()) return true;
        if (clock() - since < HOVER_MS) tries--;   // letting go would kill it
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
  // Nothing to stand on anywhere near: hover, and ask for a way out. /rtp first: it mostly goes at once, while
  // /home often takes seconds of standing still, and some servers kick a player that hangs in the air for four.
  // Then /home, then /spawn, and round again once a minute. What the server doesn't have is skipped at once.
  const ASK = [0, 7000, 19000], ROUND = 60000;
  let round = -Infinity, asks = 0, asked_ = null;
  async function noGround() {
    if (clock() - round >= ROUND) { round = clock(); asks = 0; asked_ = null; }
    const commands = require("../../shared/commands"), list = ["/rtp", homeCommand(), "/spawn"], skip = () => asks < ASK.length && commands.missing(bot, list[asks]);
    if (asked_ && asks < ASK.length && commands.missing(bot, asked_)) { round = clock() - ASK[asks]; asked_ = null; }
    while (skip()) { asks++; if (asks < ASK.length) round = Math.min(round, clock() - ASK[asks]); }
    if (asks < ASK.length && clock() >= round + ASK[asks]) {
      const c = asked_ = list[asks++]; if (c === "/rtp") sentAway = clock();
      log("warn", `Flying: nothing to land on here, so it hovers and sends ${c}`); commands.send(bot, c); listen();
    }
    for (const end = Date.now() + 500; Date.now() < end && fly && !over;) await sleep(50);
    return !fly;
  }
  // /rtp got it out, so it stands somewhere far away: home from there, unless its job or somebody else is at it already.
  let sentAway = -Infinity;
  async function homeAgain() {
    const calm = () => !over && !saving && !fly && bot.entity?.onGround && !bot.torikHold;
    const far = () => { try { const h = require("../../shared/home").homeOf(bot), p = me(); return !h || Math.hypot(h.x - p.x, h.z - p.z) > 100; } catch { return true; } };
    for (const end = Date.now() + 15000; Date.now() < end && !over && !bot.entity?.onGround;) await sleep(200);
    for (const after of [3000, 12000]) {
      const p = me()?.clone(); await sleep(after);
      if (!calm() || !far() || !p || p.distanceTo(me()) > 3 || bot.pathfinder?.goal || bot.targetDigBlock || bot.currentWindow) return;
      log("info", `Flying: /rtp got it out, now ${homeCommand()}`); require("../../shared/commands").send(bot, homeCommand());
    }
  }
  // What the server says to that, for the log on this computer.
  let hears = null;
  function listen() {
    hears?.(); let left = 4; if (typeof bot.on !== "function") return;
    const hear = (text, position) => { if (String(position) === "chat" || !String(text).trim() || left-- <= 0) return; log("info", `Flying: the server said: ${String(text).trim().slice(0, 160)}`); };
    const t = setTimeout(() => hears?.(), 8000); t.unref?.(); hears = () => { clearTimeout(t); bot.removeListener("messagestr", hear); hears = null; }; bot.on("messagestr", hear);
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
  // Combat's NoFall takes the damage out of a fall. catch.js knows whether that can be trusted.
  const noFall = () => { try { return bot.torikCatch?.noFall ? bot.torikCatch.noFall() : !!combat()?.noFall?.(id()); } catch { return false; } };
  // Such a fall costs nothing, but a bot shouldn't walk into one: what it was doing when it left the ground. No places.
  function sayFall(deep) {
    if (clock() - toldFall < 30000) return; toldFall = clock();
    const s = led?.[0], from = left || {}, moved = (clock() - movedAt) / 1000;
    log("info", `Falls about ${Math.round(deep)} blocks; NoFall takes care of it. It left the ground ${from.digs ? `while digging ${from.digs}` : s ? `on a walk${s.kind ? ` (${s.kind})` : ""}, next step ${Math.round(Math.abs(s.y - from.y))} ${s.y < from.y - 0.5 ? "lower" : s.y > from.y + 0.5 ? "higher" : "up or down"}` : "without a walk"}${moved < 60 ? `, ${Math.round(moved)} s after the server moved it` : ""}`);
  }
  // Every tick on foot. A fall is let be until it would kill: then the bot flies back to where it stood.
  function watch() {
    const e = bot.entity, p = e.position;
    if (!ready()) { inLava = 0; cushionUntil = null; peak = e.onGround || peak === null ? p.y : Math.max(peak, p.y); return; }
    if (e.isInLava) { if (++inLava >= 3) return danger("lava"); } else inLava = 0;
    if (e.onGround || e.isInWater || e.elytraFlying || bot.vehicle) { peak = p.y; if (e.onGround) { stood = true; cushionUntil = graceUntil = 0; remember(); } led = null; return; }
    if (!led) { left = { y: p.y, digs: bot.targetDigBlock?.name || "" }; try { led = bot.torikWalking?.ahead?.() || []; } catch { led = []; } }   // first moment off the ground: the next step is the one that led over the edge
    if (peak === null || p.y > peak) peak = p.y;
    const fallen = peak - p.y;
    if (fallen < 3 || e.velocity.y > -0.3) return;
    air.fresh();
    if (air.wades(p)) { peak = p.y; return; }   // any water breaks a fall
    const u = air.under(p);
    if (u.kind === "void") return stood && (fallen >= 5 || p.y < air.bottom()) ? danger("void") : undefined;
    if (u.kind === "lava") return danger("lava");
    if (u.kind !== "ground") return;
    const hurt = Math.ceil(peak - u.y - 3), kills = hurt >= (bot.health ?? 20), soft = !kills && hurt > 0 && (clock() < graceUntil || (clock() < cushionUntil && !!how({ rescue: true })));
    if (!soft && (!kills || noFall())) { if (kills) sayFall(peak - u.y); return; }
    danger(soft ? "end of a flight" : "deadly fall");
  }
  function danger(what) {
    if (saving || bot.isAlive === false || (bot.health ?? 20) <= 0) return;
    // One at a time: Combat & safety leads a bot out of lava on foot. It can't do anything about a fall.
    if (what === "lava" && combat()?.isSteering?.(id())) return;
    const way = how({ guess: true, rescue: true });
    if (!way && (what !== "end of a flight" || clock() >= graceUntil)) { if (clock() - complained > 30000) { complained = clock(); log("warn", `${what === "void" ? "Falling into the void" : what === "lava" ? "In or above lava" : "A deadly fall"}: can't fly out of it, ${permit.choice() === "off" || !permit.rescues(id()) ? "flying is switched off" : "flying isn't known to be allowed on this server"}`); } return; }
    save(what, way || "plain").catch(e => log("warn", `Flying to safety failed: ${e.message}`)).finally(() => { saving = bot.torikSaving = false; });
  }
  // Saved from the same ledge again: { x, y, z, world, n, at, told }. The walker is told not to go that way, and if that
  // doesn't help either, it isn't put back there any more.
  let ledges = [];
  function ledge() {
    const s = stands.find(s => s.world === world()), t = clock(); if (!s) return null;
    ledges = ledges.filter(l => t - l.at < AGAIN_MS); let l = ledges.find(l => l.world === s.world && Math.hypot(l.x - s.x, l.y - s.y, l.z - s.z) <= SAME);
    if (!l) ledges.push(l = { x: s.x, y: s.y, z: s.z, world: s.world, n: 0 });
    l.n++; l.at = t;
    // Once more a little further along the same edge counts as well: there the walk found the next place to go down.
    if (l.n >= 2 || ledges.some(o => o.told && o.world === l.world && Math.hypot(o.x - l.x, o.y - l.y, o.z - l.z) <= LEDGE_REACH + 8)) {
      l.told = true; try { bot.torikWalking?.fell?.({ step: led?.[0] || null, from: s, reach: LEDGE_REACH, ms: AGAIN_MS }); } catch {}
      log("info", `Flying: saved from the same ledge again (${l.n} at this place); ${led?.length ? "its walks go another way for a while" : "it wasn't on a walk"}${l.n > 2 ? ", and it isn't put back there" : ""}`);
    }
    return l;
  }
  // Where and how it fell, to find the mistake behind it. "info" on purpose: only warnings and errors can go
  // into an error report, and places must not.
  function details(what) {
    try {
      const at = v => `${Math.floor(v.x)} ${Math.floor(v.y)} ${Math.floor(v.z)}`, known = back(), last = stands.find(s => s.world === world()), goal = bot.pathfinder?.goal, keys = ["forward", "back", "left", "right", "jump", "sprint", "sneak"].filter(k => bot.controlState?.[k]);
      log("info", `Flying: ${what} at ${at(me())}, fell from height ${Math.round(peak ?? me().y)}; stood last at ${last ? at(last) : "no known place"}, ${known.length} of ${stands.length} places still there, ${known.some(wayBack) ? "with" : "without"} a straight way back; ${goal ? `was walking to ${goal.constructor?.name || "a goal"}${Number.isFinite(goal.x) && Number.isFinite(goal.z) ? ` ${at({ x: goal.x, y: goal.y ?? 0, z: goal.z })}` : ""}` : "had no walk"}${keys.length ? `, keys ${keys.join(" ")}` : ""}${bot.targetDigBlock ? ", digging" : ""}`);
      const steps = (led || []).map((n, i) => { const from = i ? led[i - 1] : last, deep = from ? Math.floor(from.y) - Math.floor(n.y) : 0; return `${at(n)}${n.kind ? ` ${n.kind}` : ""}${n.digs ? " digging" : ""}${n.places ? " placing" : ""}${deep > 1 ? ` ${deep} down` : ""}`; }), u = air.under(me());
      log("info", `Flying: its next steps were ${steps.join(", ") || "none"}; under it ${u.kind}${Number.isFinite(u.y) ? ` at ${u.y}` : ""}, health ${Math.round(bot.health ?? 20)}`);
    } catch {}
  }
  async function save(what, way) {
    saving = bot.torikSaving = true; taken = false;
    details(what);
    const edge = what === "end of a flight" ? null : ledge(), near = s => Math.hypot(s.x - edge.x, s.y - edge.y, s.z - edge.z) <= SAME;
    shun = edge?.n > 2 ? near : null;
    // Where it may go back to. Not to a ledge that keeps failing: after a fall down to the ground there instead, over
    // the void or lava to another place it knows, if there is one.
    const places = () => { const all = back(); if (!shun) return all; const rest = all.filter(s => !near(s)); return what === "deadly fall" ? [] : rest.length ? rest : all; };
    // Whatever moves the bot stops; its job tries again once it stands.
    walker?.halt();
    try { bot.stopDigging?.(); } catch {}
    const guess = way === "plain" && permit.plain() === "unknown", from = me().clone();
    if (way === "command") { askFly("save"); way = "ability"; }   // no time to wait for the answer
    start(way, true);
    let ok = false;
    for (let tries = 0; fly && tries < 12 && !over && bot.isAlive !== false; tries++) {
      let points = null;
      if (what !== "end of a flight") for (const s of places()) if ((points = wayBack(s))) break;
      if (!points) {
        // No straight way back: up while there is room, then the search finds one.
        const u = air.under(me());
        if (u.kind === "void" && me().y < air.bottom() + 2) await go([me().clone(), new Vec3(me().x, Math.max(air.bottom() + 2, me().y + 4), me().z)]);
        if (!fly) break;
        fly.wet = !!bot.entity.isInLava;
        // Not straight, but perhaps round a corner: to where it stood last, before any other ground.
        const known = what !== "end of a flight" && tries < 3 ? places() : [];
        if (known.length) {
          const w = await plan({ air, from: me(), goal: toward(known, true), over: true, urgent: saving, rule: kept, stop: () => !fly || over });
          if (!fly) break;
          if (w.end === "goal") { const res = await go(w.points); if (res === "arrived") { await touchdown(); ok = true; break; } if (res === "ended" || res === "moved") break; if (res === "lost") fly.lost = false; if (fly && fly.pulls >= 5) break; continue; }
        }
        ok = await land(); break;
      }
      const r = await go(points);
      if (r === "arrived") { await touchdown(); ok = true; break; }
      if (r === "ended" || r === "moved") break;
      if (r === "lost") fly.lost = false;   // it dies if it stops now
      if (fly && fly.pulls >= 5) break;
    }
    if (fly) leave();
    shun = null;
    if (edge?.told && ok) { try { bot.torikWalking?.replan?.(); } catch {} }
    const p = me();
    if (taken) {   // a death never says so; a new world makes isAlive false for a moment
      // Teleported away meanwhile (/home, /rtp, another plugin): it is out of there.
      ok = true; pilot.saved++;
      if (clock() - sentAway < 15000) { sentAway = -Infinity; setTimeout(() => homeAgain().catch(() => {}), 0); }
      log("info", `${what === "void" ? "Fell into the void" : what === "lava" ? "In lava" : what === "deadly fall" ? "A deadly fall" : "Flight ended in the air"}: it held on in the air until a teleport got it out${guess ? "; flying had not been tried on this server before" : ""}`);
    } else if (ok) {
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
    const was = fly?.last; peak = p.y; cell = ""; movedAt = clock();
    if (!fly) return;
    const d = was ? was.distanceTo(p) : 0;
    if (d > TELEPORTED || !was) { fly.sunk = 0; const f = fly; if (saving) taken = true; leave("moved"); if (f.how === "plain") graceUntil = clock() + 10000; return; }
    fly.last = p.clone(); fly.sunk = 0; fly.pulls++; pilot.pulls++; permit.pulledBack(fly.how); pilot.onPull?.(fly.how);
    settle("pulled");
  }
  const onDeath = () => { if (fly) leave("ended"); peak = null; stands = []; };
  const onEnd = () => { over = true; hears?.(); if (fly) { settle("ended"); fly = null; bot.torikFlying = false; } };
  bot._client.on("abilities", onAbilities); bot._client.on("respawn", elsewhere); bot._client.on("login", elsewhere);
  bot.on("physicsTick", onTick); bot.on("forcedMove", onForced); bot.on("death", onDeath); bot.once("end", onEnd);

  Object.assign(pilot, { may: how, mayfly, askFly, takeoff, go, land, leave, touchdown, kept, place, heuristic, isEnd, hover: () => settle("stopped"), landingNow: () => landing, get over() { return over; } });
  return pilot;
}
module.exports = { createPilot };
