// The bot saves itself, whatever job it has or hasn't: it comes up for air, gets its head out of a
// block, leaves fire and lava, and defends itself or runs when a mob hits it. Its job waits
// meanwhile (hold.js). It steers by itself instead of asking the pathfinder, which doesn't plan
// for a bot that is stuck in a block or under water.
const { Vec3 } = require("vec3");
const lib = require("./core-lib");
const creatures = require("./creatures");
const items = require("./items");
const OWNER = "rescue";
const LOOK_EVERY = 5;                          // ticks between two looks at where the bot is
const AIR_MS = 750, AIR_FULL = 20;             // the game shows 15 seconds of air as 20 steps
const BLOCKS_PER_S = 2, MARGIN_S = 4;          // coming up, and time to spare
const LONGEST_MS = 25000, CELLS = 1500;
const WALKS_PER_S = 4, BURNS_MS = 8000, LAVA_BURNS_MS = 15000, SAY_MS = 8000;
const STUCK_MS = 1200;                         // no nearer for this long: that way doesn't work
const COMMANDS_MS = 9000;                     // what /home and the like may take
const OUT_MS = 5000;                           // still being hurt by then: a command too
const FAR = 5;                                 // moved this far at once: teleported
const FIGHT_MS = 10000, RUN_REST_MS = 8000, LOW = 8, BLAST = 4;
const FROM = { drown: "water", in_wall: "wall", cramming: null, lava: "burn", in_fire: "burn", on_fire: "burn", campfire: "burn", hot_floor: "burn", cactus: "burn", sweet_berry_bush: "burn", freeze: "burn" };
// Hurt by something that goes on for as long as the bot stays there.
const ATTACKS = /^(mob_|player_attack|arrow|trident|magic|indirect_magic|wither|explosion|player_explosion|sonic_boom|dragon_breath|fireball|spit|sting|thrown|fireworks)/;
const DRAIN_MS = 1500, FAST = 5, LEAVE_UNDER = 3, WITHER_AT = 12, NO_COMMAND_MS = 60000, LEAVE_REST_MS = 8000, HEAL_MS = 120000;
const HEATS = new Set(["lava", "in_fire"]);
const HARMFUL = /^(lava|fire|soul_fire|campfire|soul_campfire|cactus|sweet_berry_bush|wither_rose|powder_snow|magma_block|cobweb)$/;
const WET = /^(water|kelp|kelp_plant|seagrass|tall_seagrass)$/;
const SEE_THROUGH = /glass|leaves|ice$|slab|stairs|fence|wall|chest|door|farmland|path$|carpet|bed$|anvil|head$|skull$|pane|sign|button|candle|snow$|grate/;
const FILLER = /^(dirt|coarse_dirt|netherrack|cobblestone|cobbled_deepslate|stone|deepslate|andesite|diorite|granite|tuff|blackstone|basalt|calcite|end_stone|.*_planks)$/;
const KEEP = /chest|shulker_box|barrel|hopper|furnace|smoker|spawner|vault|beacon|conduit|dispenser|dropper|crafter|bookshelf|lectern|jukebox|enchanting_table|anvil|brewing_stand|_bed$|sign$|respawn_anchor|frame|lodestone/;
const NO_WATER_IN = /nether/;
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];

module.exports = function createRescue(guard) {
  const { bot, hold } = guard;
  let busy = null, underSince = 0, floating = false, last = { from: null, at: 0 }, wasHealth = null, fightUntil = 0, ranAt = -Infinity, failedAt = -Infinity, told = {}, heat = { until: 0 }, pouredAt = -Infinity, kinds = null, looked = 0, hits = [], trail = [], levels = [], hitBy = null, leftAt = -Infinity;
  const self = { label: "Save itself", on: o => o.rescue || o.rescueFight, steers: () => !!busy && busy.what !== "mobs" && busy.what !== "drain" && !busy.sent, run, stop, onHurt, onDamage, onHealth, onRegistry, died, lastHits, active: () => !!busy, doing: () => busy, count: 0, last: null };

  // ---- what is around the bot ----
  const cell = p => new Vec3(Math.floor(p.x), Math.floor(p.y + 1e-3), Math.floor(p.z));
  const eye = () => bot.entity.position.offset(0, bot.entity.eyeHeight || 1.62, 0);
  const name = p => bot.blockAt(p, false)?.name ?? null;
  const wetAt = p => { const b = bot.blockAt(p, false); if (!b) return false; if (WET.test(b.name)) return true; if (b.name === "bubble_column") return false; try { const w = b.getProperties?.().waterlogged; return w === true || w === "true"; } catch { return false; } };
  // Bubbles over magma pull down onto it, faster than a bot swims up. Those over soul sand lift.
  const pulls = b => { if (b?.name !== "bubble_column") return false; try { const d = b.getProperties?.().drag; return !(d === false || d === "false"); } catch { return true; } };
  const chokes = b => !!b && b.boundingBox === "block" && !SEE_THROUGH.test(b.name) && !HARMFUL.test(b.name);
  // The cells the head is in: near an edge the eyes reach into the next one.
  function wall() {
    const e = eye(), out = [];
    for (const x of [-0.24, 0.24]) for (const z of [-0.24, 0.24]) { const b = bot.blockAt(e.offset(x, 0, z), false); if (chokes(b) && !out.some(o => o.position.equals(b.position))) out.push(b); }
    return out;
  }
  const inside = () => { try { return ` (${[...new Set(wall().map(b => b.name))].join(", ") || "one that only the server sees"}; ${name(cell(bot.entity.position)) || "?"} at its feet)`; } catch { return ""; } };
  const CONTROLS = ["forward", "back", "left", "right", "jump", "sneak", "sprint"];
  // Is nobody steering the bot? The jumps that keep it afloat are its own.
  const idle = () => !bot.torikHold && !bot.pathfinder?.goal && !bot.targetDigBlock && !bot.currentWindow && !CONTROLS.some(c => bot.controlState?.[c] && !(floating && c === "jump"));
  // In the safe zone at home no mob is fought.
  const atBase = () => guard.atBase();
  const burning = () => ((typeof bot.entity.metadata?.[0] === "number" ? bot.entity.metadata[0] : 0) & 1) === 1;
  function air() {
    const guess = AIR_FULL - (Date.now() - underSince) / AIR_MS;
    // Drowning hurts only when there is no air left, whatever number was sent last. It comes back within four seconds.
    return Math.min(typeof bot.oxygenLevel === "number" ? bot.oxygenLevel : guess, (Date.now() - drownedAt) / 1000 * 5.4);
  }
  // Places that look like air where the server gave it none (the bot can know a block wrong), for half a minute.
  let drownedAt = -Infinity; const noAir = new Map(), at_ = p => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
  const airless = p => wetAt(p) || (noAir.get(at_(p)) || 0) > Date.now();
  const facts_ = () => { try { return ` (health ${Math.round(bot.health)}, air ${Math.max(0, Math.round(air()))} of ${AIR_FULL}, height ${Math.floor(bot.entity.position.y)}, eyes in ${name(eye()) || "?"})`; } catch { return ""; } };

  // ---- the look around, a few times a second ----
  function run(o) {
    wasHealth ??= bot.health ?? null;
    // Whatever it was doing never came back: it has to be free for the next time.
    if (busy && Date.now() > busy.until + 15000) { guard.log("warn", `Combat: saving itself (${TITLE[busy.what]}) got stuck and was stopped`); died(); }
    if (bot.torikFlying) { if (busy && !busy.sent && busy.what !== "mobs") died(); floating = false; return LOOK_EVERY; }
    if (busy || !bot.entity || bot.vehicle || bot.isSleeping || o.flight) { if (floating && !busy) sink(); return LOOK_EVERY; }
    if (o.rescue) {
      const top = eye(), under = airless(top);
      if (!under) underSince = 0; else underSince ||= Date.now();
      // Where it has been since it last breathed: a way back that is known to work.
      const here = cell(bot.entity.position);
      if (!under) trail = [here]; else if (trail.length && !trail[trail.length - 1].equals(here)) { trail.push(here); if (trail.length > 300) trail = []; }
      const alone = idle();
      if (floating && (!alone || !(under || wetAt(bot.entity.position)))) sink();
      if (floating && !(under && air() < AIR_FULL / 2)) return LOOK_EVERY;
      if (under && Date.now() - failedAt > 3000 && air() <= needs(top, alone)) { begin("water"); return LOOK_EVERY; }
    }
    if (o.rescueFight && ++looked % 2 === 0 && !o.killAura && Date.now() - ranAt > RUN_REST_MS && !atBase()) {
      const near = guard.mobs.within(BLAST, e => e.name === "creeper");
      if (near.length && Math.abs(near[0].entity.position.y - bot.entity.position.y) < 3) begin("mobs", near.map(f => f.entity));
    }
    if (fightUntil && Date.now() > fightUntil) calm();
    return LOOK_EVERY;
  }
  // The air left at which it has to go up now. A bot nobody steers only sinks, so it goes at once.
  function needs(top, alone) {
    if (alone) return AIR_FULL - 2;
    const weak = bot.health <= 10 ? 4 : 0;   // no second chance: earlier
    let up = 0; for (const p = top.clone(); up < 40 && wetAt(p); p.y++) up++;
    const open = bot.blockAt(top.offset(0, up, 0), false)?.boundingBox === "empty";
    return Math.min(AIR_FULL - 3, (up / BLOCKS_PER_S + MARGIN_S + (open ? 0 : 5) + weak) * 1000 / AIR_MS);
  }
  function sink() { floating = false; try { bot.setControlState("jump", false); } catch {} }

  // ---- what hurt it ----
  // The server's list of kinds of damage, in the order their numbers count.
  function onRegistry(p) { if (/damage_type$/.test(p?.id || "") && Array.isArray(p.entries)) kinds = p.entries.map(e => String(e.key).replace(/^minecraft:/, "")); }
  function onDamage(p) {
    if (!bot.entity || p?.entityId !== bot.entity.id) return;
    const kind = kinds?.[p.sourceTypeId];
    if (HEATS.has(kind)) heat.until = Date.now() + (kind === "lava" ? LAVA_BURNS_MS : BURNS_MS);
    const by = p.sourceCauseId > 0 ? bot.entities?.[p.sourceCauseId - 1] : null;
    if (by && by !== bot.entity) hitBy = by.id;
    if (kind === "drown") drownedAt = Date.now();
    if (kind) { hits.push({ t: Date.now(), kind, by: by && by !== bot.entity ? who(by) : null, lost: 0 }); if (hits.length > 6) hits.shift(); }
    if (kind) { last.kind = kind; hurtBy(kind in FROM ? FROM[kind] : null); last.kind = kind; }
  }
  // For the log: who it was, how far off, and for an enderman whether the bot had looked it in the eye.
  function who(e) {
    const k = bot.registry.entitiesByName?.[e.name]?.metadataKeys?.indexOf("stared_at") ?? -1;
    return `${creatures.label(bot, e)}${e.position ? ` ${Math.round(e.position.distanceTo(bot.entity.position))} blocks away` : ""}${e.name === "enderman" && k >= 0 && e.metadata?.[k] === true ? ", which it had looked in the eye" : ""}`;
  }
  function hit(lost, t) { const h = hits[hits.length - 1]; if (h && t - h.t < 1000) h.lost += lost; }
  function lastHits() { const t = Date.now(); return hits.filter(h => t - h.t < 15000).slice(-3).map(h => `${h.kind.replace(/_/g, " ")}${h.by ? ` by a ${h.by}` : ""}${h.lost ? ` (-${Math.round(h.lost * 10) / 10})` : ""}, ${((t - h.t) / 1000).toFixed(1)} s before`).join("; "); }
  // Without that list: what does the bot stand in?
  function onHealth() {
    const h = bot.health, old = wasHealth, less = typeof h === "number" && old !== null && h < old; wasHealth = h;
    const t = Date.now(); levels = levels.filter(l => t - l.t <= DRAIN_MS); if (less) { levels.push({ t, h: old }); hit(old - h, t); } if (typeof h === "number") levels.push({ t, h });
    if (less && h > 0 && (kinds || last.kind)) drained(h, t, old - h);
    if (!less || kinds || !(h > 0)) return;
    const p = cell(bot.entity.position);
    if (burning() && Date.now() > heat.until) heat.until = Date.now() + BURNS_MS;
    hurtBy(wall().length ? "wall" : burning() || [0, 1, -1].some(d => HARMFUL.test(name(p.offset(0, d, 0)) || "")) ? "burn" : wetAt(eye()) && Date.now() - underSince > 12000 ? "water" : null);
  }
  // A mob far too strong, or withering, which no armor stops: a walk doesn't get it out in time, a
  // command does. At home, running away (flee.js) does that.
  const mayLeave = o => o.rescue && Date.now() - leftAt >= LEAVE_REST_MS && !(busy && busy.what !== "mobs") && !o.flight && !bot.vehicle && !bot.torikFlying && !atBase()
    && !guard.flee.active() && !guard.hide.active() && !(o.fleeLow && guard.nearHome());
  function leave(kind, lost, h) {
    if (busy) { busy.over = true; busy = null; steer(null); }
    calm(); leftAt = Date.now();
    begin("drain", { kind, lost, h });
  }
  const farming = () => guard.overrides.owners(guard.id).some(x => guard.FARMS.includes(x));
  const friend = e => !!e?.username && (guard.who.own(e.username) || guard.who.trusted(e.username));
  // Something nothing but distance helps against: by command, and where none works on foot.
  function goAway(by) {
    const o = guard.options;
    if (mayLeave(o)) { hitBy = by.id; leave(by.type === "player" ? "player_attack" : "mob_attack", 0, bot.health); }
    else if ((o.rescue || o.rescueFight) && !busy && !o.flight && !bot.vehicle && !atBase() && !guard.flee.active() && !guard.hide.active() && !(o.fleeLow && guard.nearHome()) && Date.now() - ranAt > RUN_REST_MS) begin("mobs", [by]);
  }
  // Two more blows like this one, or a second and a half like the last, and it is dead.
  function drained(h, t, blow) {
    const kind = last.kind;
    if (!kind || t - last.at > 1000 || !ATTACKS.test(kind) || !mayLeave(guard.options)) return;
    const lost = Math.max(...levels.map(l => l.h)) - h;
    // On a trip half its health is where it leaves; near home "Run away when hurt" says so, and at a farm mobs are the job.
    const low = h < guard.options.fleeHealth && !guard.nearHome() && !farming() && !friend(bot.entities?.[hitBy]);
    if (low || (kind.startsWith("wither") ? h <= WITHER_AT || lost >= FAST : (blow >= FAST && h < 2 * blow) || (lost >= FAST && h - lost < LEAVE_UNDER) || h <= LEAVE_UNDER)) leave(kind, lost, h);
  }
  function hurtBy(from) {
    last = { from, at: Date.now() };
    const o = guard.options;
    if (!from || busy || !o.rescue || !(bot.health > 0) || bot.vehicle || o.flight || Date.now() - failedAt < 1000) return;
    // Still alight and out of the fire: its job waits only when there is something to put it out with.
    if (from === "burn" && !standsIn() && !(burning() && (canPour() || waterWay()))) return;
    begin(from);
  }
  function onHurt(entity, by) {
    const o = guard.options;
    if (!kinds && entity === bot.entity && by && by !== bot.entity) { hitBy = by.id; last = { from: null, at: Date.now(), kind: "mob_attack" }; }
    // An enderman isn't fought (guard.js says when), and nothing outruns one: it teleports.
    if (entity === bot.entity && by?.name === "enderman" && (o.sparesEndermen || !o.killAura) && bot.health > 0) return goAway(by);
    // Neither is a mob that looks like a player: it is one of the strong ones, and no weapon rule fits it.
    if (entity === bot.entity && bot.health > 0 && guard.pretends(by)) return goAway(by);
    if (entity !== bot.entity || !o.rescueFight || busy || o.flight || !(bot.health > 0) || atBase()) return;
    const kind = by && by !== bot.entity ? creatures.kindOf(by) : null;
    if (kind !== "hostile" && kind !== "neutral") return;
    // Another plugin that has the bot fight, or the way out at home, knows better.
    if (guard.overrides.owners(guard.id).some(x => x !== OWNER) || guard.flee.active() || guard.hide.active()) return;
    const fists = !guard.hands.carried().some(i => items.weaponScore(i, bot.registry) > 0), canHit = creatures.mayHit(bot, by, { ...o, ...FIGHT }, guard.who);
    if ((bot.health <= LOW || (fists && !o.killAura) || !canHit) && Date.now() - ranAt > RUN_REST_MS) return begin("mobs", [by]);
    if (canHit) fight(by);
  }

  // ---- fighting: Kill Aura for a while, only for what is after the bot ----
  const FIGHT = { killAura: true, auraHostile: true, auraNeutral: false, auraAnimals: false, auraPlayers: false, auraHitBack: true, auraDefend: true };
  function fight(by) {
    if (guard.options.killAura && !fightUntil) return;
    if (!fightUntil) { note("fight", `a ${creatures.label(bot, by)} attacks: hitting back`); fightUntil = Infinity; guard.overrides.set(guard.id, OWNER, { ...FIGHT, auraRange: 3, auraWallsRange: 0 }); guard.refresh(); }
    fightUntil = Date.now() + FIGHT_MS;
  }
  function calm() { if (!fightUntil) return; fightUntil = 0; guard.overrides.clear(guard.id, OWNER); if (!guard.closed) guard.refresh(); }

  // ---- saving it ----
  const ACTIONS = { drain: leaveNow, water: comeUp, wall: getOut, burn: leaveFire, mobs: getAway };
  const TITLE = { water: "under water and running out of air", wall: "its head is in a block", burn: "in fire or on fire", mobs: "a mob attacks and it can't fight well now", drain: "losing health too fast to stay" };
  const WAS = { water: "under water", wall: "stuck in a block", burn: "in fire or on fire", drain: "losing health too fast" };
  function note(what, text, soon = false) { self.last = text; if (Date.now() - (told[what] || 0) < (soon ? 1000 : SAY_MS)) return false; told[what] = Date.now(); guard.log("info", `Combat: saving itself: ${text}`); return true; }
  function begin(what, extra) {
    if (busy || guard.closed || bot.torikFlying) return;
    if (floating) sink();
    const job = busy = { what, over: false, alone: idle(), at: Date.now(), until: Date.now() + LONGEST_MS };
    self.count++; const said = note(what, TITLE[what] + (what === "water" ? facts_() : what === "wall" ? inside() : ""), what === "water" && bot.health <= 12);
    hold.take(OWNER);
    hold.anyway(async () => {
      let ok = false;
      try { ok = await ACTIONS[what](job, extra); }
      catch (e) { if (!guard.closed && !job.over) guard.log("warn", `Combat: saving itself (${TITLE[what]}): ${e.message}`); }
      if (job.over) return;
      steer(null); busy = null;
      if (!ok) { failedAt = Date.now(); if (bot.entity) note(`${what}!`, `${TITLE[what]}, and it found no way out yet, health ${Math.round(bot.health)}/20${what === "water" ? facts_() : ""}`); }
      else if (said && what !== "mobs" && !guard.closed && bot.entity && bot.health > 0) guard.log("info", `Combat: saved itself: it was ${WAS[what]}, after ${Math.round((Date.now() - job.at) / 1000)} s, health ${Math.round(bot.health)}/20${what === "water" ? facts_() : ""}`);
      hold.drop(OWNER);
      // Nobody else moves it: it stays up by itself.
      if (what === "water" && job.alone && !guard.closed && bot.entity && wetAt(bot.entity.position)) { floating = true; try { bot.setControlState("jump", true); } catch {} }
    });
  }
  const going = job => !job.over && !guard.closed && !!bot.entity && bot.health > 0 && Date.now() < job.until;
  // The next tick of the bot's body, or a moment when that stands still.
  const tick = () => new Promise(done => { const t = setTimeout(fin, 150); function fin() { clearTimeout(t); bot.removeListener("physicsTick", fin); done(); } bot.on("physicsTick", fin); });
  let dives = false;
  function steer(to, { jump = false, forward = true, down = false, low = false } = {}) {
    try {
      // Down in the water like a player who holds sneak: by itself it only sinks half a block a second.
      if (down || low || dives) { dives = down || low; bot.setControlState("sneak", dives); if (down) bot.entity.velocity.y -= 0.04; }
      if (!to) { bot.setControlState("forward", false); bot.setControlState("jump", false); return; }
      const p = bot.entity.position, x = to.x - p.x, z = to.z - p.z;
      if (forward) bot.look(Math.atan2(-x, -z), 0, true)?.catch?.(() => {});
      bot.setControlState("forward", forward); bot.setControlState("jump", jump);
    } catch {}
  }

  // ---- ways ----
  // The cells it can get to, near ones first. good(cell, facts): is this one it? Resolves to the way
  // there, or null. The cell it is in now may be anything.
  function way(good, { cells = CELLS, avoid = true, climb = true, bad = null, bubbles = !avoid } = {}) {
    const start = cell(bot.entity.position), seen = new Map(), key = p => `${p.x},${p.y},${p.z}`;
    const facts = p => {
      const k = key(p); let f = seen.get(k); if (f) return f;
      const b = bot.blockAt(p, false), n = b?.name, harm = !!n && HARMFUL.test(n), pull = pulls(b);
      seen.set(k, f = { open: !!b && (b.boundingBox === "empty" || n === "powder_snow") && !(harm && avoid) && !(pull && !bubbles), harm, pull, wet: wetAt(p), swim: wetAt(p) || n === "lava" || n === "bubble_column", solid: b?.boundingBox === "block" });
      return f;
    };
    const fits = p => facts(p).open && facts(p.offset(0, 1, 0)).open;
    const list = [{ p: start, from: null, fell: 0 }], had = new Set([key(start)]);
    for (let i = 0; i < list.length && i < cells; i++) {
      const at = list[i], p = at.p, below = p.offset(0, -1, 0), up = p.offset(0, 1, 0), swims = facts(p).swim || facts(up).swim, stands = facts(below).solid;
      if (i && good(p, facts, stands)) { const out = []; for (let n = at; n.from; n = n.from) out.unshift(n.p); return out; }
      const add = (q, fell = 0) => { const k = key(q); if (!had.has(k) && !(bad && (bad.has(k) || bad.has(`${key(p)}>${k}`)))) { had.add(k); list.push({ p: q, from: at, fell }); } };
      const pulled = facts(p).pull || facts(up).pull;
      if (swims && !pulled && fits(up)) add(up);
      if (stands || swims || !i) for (const [x, z] of SIDES) {
        const q = p.offset(x, 0, z);
        if (fits(q)) add(q);
        else if (climb && !(pulled && swims) && (facts(up.offset(0, 1, 0)).open || (!i && !fits(p))) && fits(q.offset(0, 1, 0))) add(q.offset(0, 1, 0));
      }
      if (!stands && fits(below) && at.fell < 3) add(below, facts(below).swim ? 0 : at.fell + 1);
    }
    return null;
  }
  // Goes there. enough(): is it out already? bad: gets the step it couldn't do, so that the next way is another one.
  async function follow(job, path, enough = () => false, bad = null) {
    let came = cell(bot.entity.position);
    for (const q of path) {
      const to = q.offset(0.5, 0, 0.5), failed = () => { if (bad) { const k = `${q.x},${q.y},${q.z}`, step = `${came.x},${came.y},${came.z}>${k}`; if (bad.has(`?${k}`)) bad.add(k); bad.add(`?${k}`); bad.add(step); } return false; };
      let best = Infinity, better = Date.now();
      for (const end = Date.now() + 2500; ;) {
        if (!going(job)) return false;
        if (enough()) return true;
        const p = bot.entity.position, flat = Math.hypot(to.x - p.x, to.z - p.z), up = to.y - p.y;
        if (flat < 0.3 && up < 0.35 && up > -0.6) break;
        const left = Math.hypot(flat, up); if (left < best - 0.05) { best = left; better = Date.now(); }
        if (Date.now() > end || Date.now() - better > STUCK_MS) return failed();
        const swims = bot.entity.isInWater || bot.entity.isInLava;
        // Round a corner it is in line first: a current holds a bot that only leans on the edge.
        const side = !swims || flat < 0.3 ? null : q.x !== came.x && Math.abs(to.z - p.z) > 0.18 ? "z" : q.z !== came.z && Math.abs(to.x - p.x) > 0.18 ? "x" : null;
        // Magma doesn't hurt who sneaks over it.
        const low = bot.entity.onGround && onMagma() && up > -0.4 && up < 0.4;
        steer(side === "z" ? new Vec3(p.x, to.y, to.z) : side === "x" ? new Vec3(to.x, to.y, p.z) : to, { forward: flat > 0.15, jump: swims ? up > -0.05 && !low : up > 0.4, down: bot.entity.isInWater && !bot.entity.onGround && up < -0.4 && flat < 0.5, low });   // a passage two high leaves 0.2 over its head
        await tick();
      }
      came = q;
    }
    return true;
  }
  const mayDig = b => !!b && b.diggable !== false && b.hardness !== -1 && b.name !== "bedrock" && !KEEP.test(b.name) && !guard.mayNotDig();
  async function dig(b, ms = 12000) {
    const tool = toolFor(b);
    if (tool && bot.heldItem !== tool) { try { await guard.inTime(guard.hands.exclusive(() => guard.hands.hold(tool))); } catch {} }
    try { await guard.limited(bot.dig(b, true), ms, "digging out"); return true; } catch { try { bot.stopDigging(); } catch {} return false; }
  }
  // Near a base nothing is dug, sand and gravel included: there a command takes it out, and back home.
  // Elsewhere only when there is no other way at all (anywhere).
  // stop(): it is out already.
  async function sendAway(anywhere = false, stop = () => false, back = true, quick = false) {
    if (!anywhere && !guard.mayNotDig()) return false;
    // The commands, and the walk back after them, are made of steps of others.
    if (busy) busy.sent = true;
    if (busy) busy.until = Math.max(busy.until, Date.now() + 150000);
    const o = guard.options, home = o.traceReturnCommand || "/home";
    for (const command of new Set(quick ? [o.fleeCommand, home, o.traceHideCommand] : [home, o.traceHideCommand, o.fleeCommand])) {
      if (!command) continue;
      try { if (lib("teleport").missing?.(bot, command)) continue; } catch {}   // the server doesn't know it
      const from = bot.entity?.position.clone(); if (!from || guard.closed || stop()) return false;
      if (!quick) steer(null);
      bot.chat(command); let was = from;
      for (let i = 0; i < 40 && !guard.closed && bot.entity; i++) {
        await guard.nap(100);
        const now = bot.entity?.position.clone(), moved = now ? now.distanceTo(quick ? was : from) : 0; was = now || was;   // quick: it may be running
        if (!(moved > FAR)) { if (stop()) return false; continue; }
        await guard.nap(500);
        if (command === home || !guard.home()) return true;
        if (!back) return "back";
        await guard.goHome(3);
        return true;
      }
    }
    return false;
  }

  // ---- out of the water ----
  async function comeUp(job) {
    const breathes = () => !!bot.entity && !airless(eye()), breath = () => (q, facts) => { const top = q.offset(0, 1, 0); return facts(top).open && !airless(top) && !facts(top).pull && !harms(q); };
    // The nearest air it can swim to; where that way doesn't work, another one, then back the way it
    // came, then through the roof. Out of air and still under water, it asks for a command meanwhile.
    const bad = new Set(); let back = trail.length > 1;
    for (let places = 0; ; places++) {
      for (let i = 0; i < 200 && going(job) && !breathes() && !job.away; i++) {
        if (lifeLeft() < COMMANDS_MS) askAway(job, breathes);
        const over = () => job.away || breathes() || (mayAsk(job) && lifeLeft() < COMMANDS_MS);   // a command just didn't work: it swims on
        const path = way(breath(), { cells: 4000, bad }) || way(breath(), { cells: 4000, bad, bubbles: true });
        await tick(); if (!bot.entity) break;
        if (back && (i > 0 || !path)) { back = false; if (await follow(job, wayBack(), over)) continue; }
        if (path) { if (path.length) await follow(job, path, over, bad); continue; }
        if (await digUp(job) || job.away) continue;
        // Nothing left: a command, and meanwhile all of it once more.
        bad.clear(); askAway(job, breathes); await guard.nap(200);
      }
      if (job.asking && (job.away || bot.entity)) await Promise.race([job.asking, guard.nap(breathes() ? 1000 : 13000)]);
      if (job.away) { steer(null); if (job.away === "back") await guard.goHome(3); return true; }
      if (!breathes()) return false;
      if (await breathIn(job, breathes)) break;
      if (!going(job) || places > 5) return false;
      job.until = Math.max(job.until, Date.now() + 12000);
    }
    if ((job.alone || bot.health <= 10) && going(job)) {   // weak: out of the water before its job goes on
      const shore = way((q, facts, stands) => stands && !harms(q) && !facts(q).wet && !facts(q.offset(0, 1, 0)).wet);
      if (shore) await follow(job, shore);
    }
    return true;
  }
  // The whole pocket, as far as it's close by.
  function mistrust(start) {
    const until = Date.now() + 30000, list = [start]; for (const [k, u] of noAir) if (u < Date.now()) noAir.delete(k); noAir.set(at_(start), until);
    for (let i = 0; i < list.length && i < 400; i++) for (const d of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      const q = list[i].offset(...d); if (noAir.has(at_(q)) || q.distanceTo(start) > 4 || wetAt(q) || bot.blockAt(q, false)?.boundingBox !== "empty") continue; noAir.set(at_(q), until); list.push(q);
    }
  }
  // Stays up until it has its breath back, which is what counts and not how it looks. Where the air doesn't rise, or
  // it goes on drowning, there is none, and it looks for another place: two rescues in a row had ended without any
  // air, and the bot was dead. Resolves to: has it got it back?
  async function breathIn(job, breathes) {
    const from = Date.now(), told_ = typeof bot.oxygenLevel === "number"; let best = air(), rose = from, up = from;
    while (going(job)) {
      const t = Date.now(), a = air(); if (breathes()) up = t; else if (t - up > 800) return false;
      if (a >= AIR_FULL - 1 && breathes()) return true;
      if (!told_ && t - from > 4000) return true;
      if (a > best) { best = a; rose = t; }
      if (drownedAt > from + 700 || t - rose > 1800) { if (up === t) mistrust(cell(eye())); return false; }   // breathing gives it a step of air every 0.2 s
      steer(bot.entity.position, { forward: false, jump: bot.entity.isInWater }); await tick();
    }
    return false;
  }
  // Commands, while it goes on trying by itself. job.away: one of them took it out.
  const mayAsk = job => !job.asking && Date.now() - (job.askedAt ?? -Infinity) >= 15000;
  function askAway(job, stop) {
    if (!mayAsk(job)) return;
    job.asking = sendAway(true, () => job.over || !(bot.health > 0) || stop(), false, true).catch(() => false).then(ok => { job.away = ok; job.asking = null; job.askedAt = Date.now(); if (!ok) busy && (busy.sent = false); });
  }
  // From the place on its trail nearest to it, back to where it last breathed.
  function wayBack() {
    const p = bot.entity.position; let n = -1, near = 3;
    trail.forEach((q, i) => { const d = q.offset(0.5, 0, 0.5).distanceTo(p); if (d <= near) { near = d; n = i; } });
    return trail.slice(0, n + 1).reverse();
  }
  // How long it can still live under water: its air, then its health at two a second.
  const lifeLeft = () => Math.max(0, air()) * AIR_MS + Math.max(0, (bot.health || 0) - 2) * 500;
  const toolFor = b => bot.pathfinder?.bestHarvestTool?.(b) || null;
  // Afloat it digs five times slower than with its feet on something, and in water five times slower again.
  function digMs(b, stands) {
    const tool = toolFor(b), hat = guard.hands.slots()[5], list = x => { try { return x?.enchants || []; } catch { return []; } };
    try { return b.digTime(tool?.type ?? null, false, true, !stands, [...list(tool), ...list(hat)], bot.entity.effects); } catch { return Infinity; }
  }
  const filler = () => guard.hands.carried().find(i => FILLER.test(i.name));
  // Something under its feet, right below the roof. Resolves to: does it stand?
  async function standUp(job, at) {
    const floor = at.offset(0, -1, 0), item = filler();
    if (bot.blockAt(floor, false)?.boundingBox !== "block") {
      const side = item && [[0, -1, 0], ...SIDES.map(([x, z]) => [x, 0, z])].map(d => new Vec3(...d)).find(d => bot.blockAt(floor.plus(d), false)?.boundingBox === "block");
      if (!side) return false;
      const before = await guard.hands.exclusive(() => guard.hands.hold(item));
      try { await guard.limited(bot.placeBlock(bot.blockAt(floor.plus(side)), side.scaled(-1)), 2500, "placing a block"); } catch {} finally { guard.hands.exclusive(() => guard.hands.back(before)).catch(() => {}); }
    }
    steer(null);
    for (const end = Date.now() + 2500; going(job) && Date.now() < end;) { if (bot.entity.onGround) return true; await tick(); }
    return !!bot.entity?.onGround;
  }
  // No way around: one block of the roof. When that takes longer than its air and health last, a command takes it out.
  async function digUp(job) {
    const failed = new Set();
    while (going(job)) {
      await tick(); if (!bot.entity) return false;
      if (!airless(eye())) return true;
      const p = cell(bot.entity.position);
      let up = 2, over = bot.blockAt(p.offset(0, up, 0), false);
      while (up < 12 && over?.boundingBox === "empty" && !HARMFUL.test(over.name)) over = bot.blockAt(p.offset(0, ++up, 0), false);
      if (!mayDig(over) || over.boundingBox === "empty") return false;
      // The bottom may be near enough to reach the roof from there.
      let down = 0; while (down < 6 && bot.blockAt(p.offset(0, -down - 1, 0), false)?.boundingBox === "empty") down++;
      const reach = over.position.y - (p.y - down + 1.62) <= 4 && down < 6, roof = p.offset(0, up - 2, 0);
      const rise = (up - 2) / BLOCKS_PER_S * 1000, ways = [["afloat", rise + digMs(over, false)]];
      if (reach) ways.push(["bottom", down * 1500 + digMs(over, true)]);
      if (filler() || bot.blockAt(roof.offset(0, -1, 0), false)?.boundingBox === "block") ways.push(["block", rise + 2500 + digMs(over, true)]);
      for (let i = ways.length; i--;) if (failed.has(ways[i][0])) ways.splice(i, 1);
      ways.sort((a, b) => a[1] - b[1]);
      if (!ways.length) return false;
      const [how, ms] = ways[0];
      const late = ms > lifeLeft() - COMMANDS_MS;   // then it asks for a command while it digs
      job.until = Math.max(job.until, Date.now() + Math.min(ms, 120000) + 5000);
      if (how === "bottom") { steer(null); for (const end = Date.now() + down * 2500 + 500; going(job) && !bot.entity.onGround && Date.now() < end;) await tick(); }
      else {
        if (up > 2 && !await follow(job, [roof], () => !airless(eye()))) return false;
        if (!airless(eye())) return true;
        steer(roof.offset(0.5, 0, 0.5), { forward: false, jump: true });
        if (how === "block") { for (let i = 0; i < 20 && going(job) && bot.entity.position.y < roof.y + 0.1; i++) await tick(); await standUp(job, roof); }
      }
      if (!bot.entity) return false;
      if (how !== "afloat" && !bot.entity.onGround) { failed.add(how); continue; }
      // Something else may let go of the keys meanwhile, and a bot that sinks is soon out of reach.
      let done = false; if (late) askAway(job, () => done);
      const gone = (async () => { while (!done && !job.away) await guard.nap(100); return "gone"; })();
      if (how === "afloat") (async () => { while (!done && going(job) && bot.entity.position.distanceTo(roof) < 6) { steer(roof.offset(0.5, 0, 0.5), { forward: false, jump: true }); await tick(); } })();
      try {
        const dug = await Promise.race([dig(over, Math.min(ms, 120000) + 2000), gone]);
        if (job.away) { done = true; steer(null); try { bot.stopDigging(); } catch {} return true; }
        if (!dug) { failed.add(how); if (failed.size >= ways.length) return false; } else return true; } finally { done = true; steer(null); }
    }
    return false;
  }

  // ---- out of a block ----
  async function getOut(job) {
    const calm = async () => { const t = last.at; await guard.nap(700); return last.at === t || last.from !== "wall"; };
    const out = (q, facts, stands) => stands && !facts(q).swim;
    for (let i = 0; i < 8 && going(job); i++) {
      let blocks = wall();
      // The bot sees nothing there, but the server says so: ask what is really there.
      if (!blocks.length) { if (i && await calm()) return true; await ask(); blocks = wall(); }
      const path = way(out, { cells: 60 });
      if (path && await follow(job, path.slice(0, 3)) && !wall().length) { steer(null); if (await calm()) return true; continue; }
      steer(null);
      const b = blocks.find(mayDig);
      if (b) { await dig(b); await guard.nap(100); if (!wall().length && await calm()) return true; continue; }
      if (!blocks.length && await calm()) return true;
      if (await sendAway()) return true;
      await guard.nap(300);
    }
    return !wall().length && calm();
  }
  // A click on a place makes the server send what is there. Not with something in the hand that the
  // click would use.
  async function ask() {
    const held = bot.heldItem;
    if (held && !/_(sword|pickaxe)$/.test(held.name)) {
      const free = [...Array(9).keys()].find(i => { const s = guard.hands.slots()[36 + i]; return !s || /_(sword|pickaxe)$/.test(s.name); });
      if (free === undefined) return;
      bot.setQuickBarSlot(free);
    }
    const e = eye().floored();
    for (const p of [e, e.offset(0, -1, 0)]) { try { await guard.limited(bot.activateBlock({ position: p, name: "air" }), 1000, "looking"); } catch {} }
    await guard.nap(250);
  }

  // ---- out of fire, lava and the like ----
  const onMagma = () => { const p = bot.entity.position; for (const x of [-0.29, 0.29]) for (const z of [-0.29, 0.29]) if (name(p.offset(x, -0.2, z)) === "magma_block") return true; return false; };
  const harms = p => [0, 1].some(d => HARMFUL.test(name(p.offset(0, d, 0)) || "")) || name(p.offset(0, -1, 0)) === "magma_block";
  const standsIn = () => { const p = bot.entity.position; for (const x of [-0.29, 0.29]) for (const z of [-0.29, 0.29]) if (harms(cell(p.offset(x, 0, z)))) return true; return false; };
  // Water it can get to before it stops burning by itself.
  function waterWay() {
    if (NO_WATER_IN.test(String(bot.game?.dimension))) return null;
    const path = way((q, facts) => facts(q).wet && !facts(q).harm, { cells: CELLS, avoid: !standsIn() });
    return path && path.length / WALKS_PER_S < Math.max(2, (heat.until - Date.now()) / 1000 - 1) ? path : null;
  }
  const waterBucket = () => guard.hands.carried().find(i => i.name === "water_bucket");
  // Water evaporates in the Nether, and near a base none is poured.
  const canPour = () => Date.now() - pouredAt > 10000 && !NO_WATER_IN.test(String(bot.game?.dimension)) && !!waterBucket() && !guard.mayNotDig();
  async function leaveFire(job) {
    const bad = new Set(), out = () => !!bot.entity && !standsIn();
    while (going(job) && !job.away) {
      if (standsIn()) {
        // Still being hurt after a few seconds: a command as well, while it goes on trying.
        if (Date.now() - last.at < 2000 && (Date.now() - job.at > OUT_MS || bot.health <= LOW)) askAway(job, out);
        const beside = (q, facts) => SIDES.some(([x, z]) => [0, 1].some(y => { const f = facts(q.offset(x, y, z)); return f.harm || f.pull; }));
        const safe = (q, facts, stands) => (stands || facts(q).wet) && !harms(q) && !facts(q).pull && !facts(q.offset(0, 1, 0)).pull;
        const path = way((q, f, s) => safe(q, f, s) && !beside(q, f), { cells: 400, avoid: false, bad }) || way(safe, { cells: 400, avoid: false, bad });
        if (path) await follow(job, path, () => job.away, bad);
        else if (onMagma()) await waitLow(job, out, bad);
        else if (bad.size) { bad.clear(); askAway(job, out); await guard.nap(200); }
        else if (!job.asking) return sendAway(true);
        await tick(); continue;
      }
      steer(null);   // or it walks on, over a small safe spot into the next one
      // The server says a moment later that it burns.
      for (let i = 0; i < 6 && !burning() && going(job); i++) await tick();
      if (!burning()) return true;
      if (standsIn()) continue;
      const path = waterWay();
      if (canPour() && !(path && path.length <= 3)) { steer(null); if (!bot.entity.onGround) { await tick(); continue; } await pour(); continue; }
      if (!path) return true;   // nothing here to put it out with: its job goes on meanwhile
      if (await follow(job, path, () => !burning())) for (const end = Date.now() + 1500; burning() && going(job) && Date.now() < end;) await tick();
      await tick();
    }
    steer(null);
    if (job.away) { if (job.away === "back") await guard.goHome(3); return true; }
    return !standsIn() && !burning();
  }
  // No way off the magma: low down, where it doesn't hurt, it asks for a command and digs to the side.
  async function waitLow(job, out, bad) {
    const low = () => steer(null, { low: true });
    low(); bad.clear(); askAway(job, out);
    const p = cell(bot.entity.position), at = q => bot.blockAt(q, false);
    const sides = SIDES.map(([x, z]) => [p.offset(x, 1, z), p.offset(x, 0, z)].map(at)).filter(two => two.every(b => b && (b.boundingBox === "empty" ? !HARMFUL.test(b.name) && !pulls(b) : mayDig(b) && !HARMFUL.test(b.name))) && at(two[1].position.offset(0, -1, 0))?.name !== "magma_block")
      .map(two => two.filter(b => b.boundingBox !== "empty")).filter(two => two.length).map(two => ({ two, ms: two.reduce((n, b) => n + digMs(b, true), 0) })).sort((a, b) => a.ms - b.ms);
    const side = !job.dugFor && sides[0]; if (!side || side.ms > 90000) { for (let i = 0; i < 10 && going(job) && !job.away; i++) { low(); await tick(); } return; }
    job.until = Math.max(job.until, Date.now() + side.ms + 8000);
    let done = false; const gone = (async () => { while (!done && !job.away) { low(); await tick(); } return "gone"; })();
    try { for (const b of side.two) { const dug = await Promise.race([dig(b, digMs(b, true) + 2000), gone]); if (job.away) { try { bot.stopDigging(); } catch {} break; } if (!dug) { job.dugFor = true; break; } } } finally { done = true; }
  }
  // Water over its own feet, and back into the bucket before it runs far.
  async function pour() {
    pouredAt = Date.now();
    const sources = () => { const p = cell(bot.entity.position), out = []; for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) { const b = bot.blockAt(p.offset(x, y, z), false); if (b?.name === "water" && !(b.metadata > 0)) out.push(b.position); } return out; };
    const had = sources(), ours = () => sources().filter(p => !had.some(q => q.equals(p))), alive = () => !guard.closed && !!bot.entity && bot.health > 0;
    const soon = async (test, ms) => { for (const end = Date.now() + ms; Date.now() < end && alive();) { if (test()) return true; await tick(); } return test(); };
    try {
      await guard.inTime(guard.hands.exclusive(async () => {
        const item = waterBucket(); if (!item) return;
        const before = await guard.hands.hold(item);
        try {
          if (!alive()) return;
          bot.look(bot.entity.yaw, -Math.PI / 2, true)?.catch?.(() => {}); await tick(); await tick();
          bot.activateItem();
          if (!await soon(() => alive() && ours().length > 0, 1000)) return;
          pouredAt = -Infinity;   // it works here: next time again
          await soon(() => !burning(), 700);
          for (let i = 0; i < 5 && alive(); i++) {
            const spot = ours()[0]; if (!spot) break;
            const empty = bot.heldItem?.name === "bucket" ? null : guard.hands.carried().find(i => i.name === "bucket");
            if (empty) await guard.hands.hold(empty);
            if (bot.heldItem?.name !== "bucket") break;
            bot.lookAt(spot.offset(0.5, 0.5, 0.5), true)?.catch?.(() => {}); await tick(); await tick();
            bot.activateItem();
            await soon(() => alive() && !ours().length, 600);
          }
        } finally { if (alive()) await guard.hands.back(before); }
      }));
    } catch (e) { guard.log("info", `Combat: saving itself: the water bucket: ${e.message}`); }
    if (alive() && ours().length) guard.log("info", "Combat: saving itself: couldn't take the water back up");
  }

  // ---- away at once ----
  async function leaveNow(job, { kind, lost, h }) {
    const o = guard.options, by = guard.mobs.within(16, e => creatures.kindOf(e) === "hostile").slice(0, 3).map(f => `${creatures.label(bot, f.entity)} ${Math.round(f.distance)} blocks away`);
    guard.log("warn", `Combat: health ${Math.round(h)}/20${lost ? `, ${Math.round(lost)} lost within ${DRAIN_MS / 1000} s` : ""} (${kind.replace(/_/g, " ")}${by.length ? `; near: ${by.join(", ")}` : ""}${lastHits() ? `; hits: ${lastHits()}` : ""}): leaving by command`);
    guard.stopMoving();
    const trip = guard.gathers() && !guard.nearHome(), world = String(bot.game?.dimension);
    // Where commands work it is gone in a moment; where they don't, it had better not stand there.
    let gone = false; const hitter = bot.entities?.[hitBy], from = guard.mobs.within(12, e => creatures.kindOf(e) === "hostile").slice(0, 5).map(f => f.entity);
    if (hitter?.position && hitter.position.distanceTo(bot.entity.position) < 12 && !from.includes(hitter)) from.unshift(hitter);
    if (from.length) (async () => { while (!gone && going(job)) { await guard.runFrom(from, 20, 12000, () => gone || !going(job)); await guard.nap(100); } })().catch(() => {});
    // The run-away command first: it needs no standing still, and home may be where the mob is.
    const left = await sendAway(true, () => job.over || !(bot.health > 0), false, true); gone = true;
    if (!left) { leftAt = Date.now() + NO_COMMAND_MS; return false; }
    guard.stopMoving();
    // Nobody walks back in there before it has healed, as far as it can.
    const eat = guard.shared().autoeat, came = Date.now(); let ate = 0;
    while (!job.over && !guard.closed && bot.health > 0 && bot.health < o.fleeReturnHealth && Date.now() - came < HEAL_MS) {
      if (last.at > came + 1000 && Date.now() - last.at < 1000 && (bot.health < o.fleeHealth || guard.pretends(bot.entities?.[hitBy])) && ATTACKS.test(last.kind || "") && !last.kind.startsWith("wither") && Date.now() - leftAt > LEAVE_REST_MS) { leftAt = Date.now(); await sendAway(true, () => job.over, false, true); }
      // It may have come out in water or in a fire.
      if (airless(eye())) { job.until = Math.max(job.until, Date.now() + LONGEST_MS); await comeUp(job); steer(null); continue; }
      if (standsIn()) { job.until = Math.max(job.until, Date.now() + LONGEST_MS); await leaveFire(job); steer(null); await guard.nap(200); continue; }
      if (bot.food < 20 && Date.now() - ate > 4000 && typeof eat?.eatNow === "function") { ate = Date.now(); try { await guard.limited(eat.eatNow(bot), 8000, "eating"); } catch {} }
      await guard.nap(500);
    }
    if (job.over || guard.closed || !(bot.health > 0)) return true;
    // A trip goes on from here: its job looks for what it needs wherever it is.
    if (trip && left === "back" && String(bot.game?.dimension) === world) { guard.log("info", `Combat: got away, health ${Math.round(bot.health)}/20; its trip goes on from here`); return true; }
    if (guard.home() && !guard.nearHome()) await guard.goHome(3);
    return true;
  }

  // ---- away from mobs ----
  async function getAway(job, from) {
    ranAt = Date.now();
    const start = bot.entity.position.clone(), near = () => from.filter(e => e.isValid !== false && e.position);
    const all = () => [...new Set([...near(), ...guard.mobs.within(8, e => creatures.kindOf(e) === "hostile").map(f => f.entity)])].slice(0, 5);
    for (let i = 0; i < 2 && going(job); i++) {
      const list = all(); if (!list.length) break;
      await guard.runFrom(list, 20, 7000, () => !going(job) || last.at > ranAt && last.from);
      if (last.at > ranAt && last.from) break;
    }
    ranAt = Date.now();
    // No way to run: hit it, whatever is in the hand.
    if (bot.entity && bot.entity.position.distanceTo(start) < 3) { const e = near().find(x => x.name !== "creeper" && x.name !== "enderman" && x.type !== "player" && x.position.distanceTo(bot.entity.position) < 5); if (e) { hold.drop(OWNER); fight(e); } }
    return true;
  }

  function died() { if (bot.health <= 0 && wasHealth > 0) hit(wasHealth, Date.now()); if (busy) { if (bot.health <= 0) guard.log("warn", `Combat: saving itself didn't work: it was ${WAS[busy.what] || "attacked"}, and died after ${Math.round((Date.now() - busy.at) / 1000)} s of trying`); busy.over = true; busy = null; steer(null); hold.drop(OWNER); } floating = false; underSince = 0; wasHealth = null; levels = []; calm(); }
  function stop() { died(); }
  return self;
};
