"use strict";
// Catching a deadly fall (rc.184), for every bot, on servers where it can't fly (flight/) and has no NoFall (Combat).
// Only a fall that would kill, or nearly, is worth it. Then, in this order:
//  - a water bucket, poured on the block it lands on right before it does, and taken back into the bucket at once.
//    Not in the Nether. On leaves, slabs and other blocks that take the water in it wouldn't help: beside them, then.
//  - a ladder on a wall beside it, close to the ground. It holds on there, slides down and takes the ladder along.
//  - to the side: in the air a bot still moves a few blocks. It goes where it lands in water, on hay or on higher ground,
//    whatever takes most of the fall away, or where the water or the ladder works.
// Near a base nothing is poured or placed. Setting core_fall_catch = "off" switches it off without a restart.
//
// What the server goes by: it adds up the way down from the moves it is told, and hands out the damage with the move that
// says "on the ground". By then the water has to be there. In a physics tick the server knows the place of the tick
// before, so the water is poured as soon as THAT place is within reach of the ground, and before the landing is told.
// A ladder only counts for the server when the bot stays in it for a moment: it goes where a move of the bot ends.
const { Vec3 } = require("vec3");
const switches = require("../utils/core-switches");

const FROM = 3.5, SPARE = 2, REACH = 4.3, EYES = 1.62, HALF = 0.3;   // blocks fallen before it looks; health it wants to keep
const AWAY = 100;        // from a home: nothing is poured or placed closer
const SOON = 45, LOOK_AGAIN = 3, SEARCH_AGAIN = 9, LONGEST = 160;   // ticks
const SCRATCH = 3;        // health: a landing that costs no more than this needs no water
const DOUBT_MS = 1800000, NEVER = 1000;
const SOFT = { hay_block: 0.2, honey_block: 0.2, slime_block: 0 }, CATCHES = /^(ladder|vine|scaffolding|cobweb|powder_snow|sweet_berry_bush|twisting_vines|twisting_vines_plant|weeping_vines|weeping_vines_plant|cave_vines|cave_vines_plant)$/;
const FACES = { north: [0, -1], south: [0, 1], west: [-1, 0], east: [1, 0] };
const KEYS = ["forward", "back", "left", "right", "jump", "sprint", "sneak"], UP = Object.fromEntries(KEYS.map(k => [k, false]));
const stats = { falls: 0, steered: 0, water: 0, ladder: 0, helpless: 0, leftBehind: 0 };
const PlayerState = (() => { try { return require("prismarine-physics").PlayerState; } catch { return null; } })();

function setup(bot, { id = null, log = () => {}, now = Date.now } = {}) {
  if (!PlayerState || !bot || bot.torikCatch) return null;
  const w = bot.torikCatch = { active: () => !!job, stats, noFall: () => noFall() };   // noFall: Combat looks after its falls, and that is trusted
  const world = { getBlock: p => bot.blockAt(p, false) }, at = (x, y, z) => bot.blockAt(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)), false);
  const carried = name => { const s = bot.inventory?.slots || []; for (let i = 36; i <= 44; i++) if (s[i]?.name === name) return s[i]; for (let i = 9; i <= 35; i++) if (s[i]?.name === name) return s[i]; return null; };
  const combat = () => globalThis.TorikBotShared?.combat;
  let peak = null, prev = null, job = null, tick = 0, doubted = -Infinity, landed = null;

  const height = b => Math.max(0, ...(b?.shapes || []).map(s => s[4]));
  // The blocks that carry a body standing here, the nearest to its middle first.
  function carriers(p) {
    const out = [];
    for (let x = Math.floor(p.x - HALF + 1e-4); x <= Math.floor(p.x + HALF - 1e-4); x++) for (let z = Math.floor(p.z - HALF + 1e-4); z <= Math.floor(p.z + HALF - 1e-4); z++) for (const y of [Math.floor(p.y - 0.01), Math.floor(p.y - 0.01) - 1]) {
      const b = at(x, y, z); if (b && Math.abs(y + height(b) - p.y) < 0.02 && b.shapes?.length) out.push({ b, x, y, z, off: Math.hypot(x + 0.5 - p.x, z + 0.5 - p.z) });
    }
    return out.sort((a, b) => a.off - b.off);
  }
  // How a fall goes on with these keys: where it ends, after how many ticks, and what it costs. null: can't be told.
  function goes(yaw, forward, push = LONGEST) {   // push: forward for this many ticks only
    const s = new PlayerState(bot, { ...UP, forward, sprint: forward }); s.yaw = yaw; const path = [];
    for (let i = 1; i <= LONGEST; i++) {
      if (i > push) s.control.forward = s.control.sprint = false;
      bot.physics.simulatePlayer(s, world);
      const p = { x: s.pos.x, y: s.pos.y, z: s.pos.z }, b = at(p.x, p.y, p.z); if (!b) return null;
      path.push(p);
      const end = hurt => ({ yaw, forward, push, path, ticks: i, at: p, hurt });
      if (s.isInLava || p.y < (bot.game?.minY ?? 0) - 1) return end(NEVER);
      if (s.isInWater || CATCHES.test(b.name)) return end(0);
      if (s.onGround) {
        const under = carriers(p)[0]?.b, soft = under ? /_bed$/.test(under.name) ? 0.5 : SOFT[under.name] ?? (under.name === "pointed_dripstone" ? 2.5 : 1) : 1;
        return end(Math.max(0, Math.ceil((peak - p.y - 3) * soft)));
      }
    }
    return null;
  }
  const nearHome = () => { try { const h = require("../shared/home").homeOf(bot), p = bot.entity.position; return !!h && Math.hypot(h.x - p.x, h.z - p.z) < AWAY; } catch { return false; } };
  const mayPlace = () => !job.home && !bot.currentWindow;
  // Water poured on this block stays on top of it.
  const holds = c => { const cell = at(c.x, c.y + 1, c.z); let p = {}; try { p = c.b.getProperties(); } catch {} return !("waterlogged" in p) && !!cell && cell.boundingBox === "empty" && cell.name !== "lava" && height(c.b) > 0.4; };
  const puddle = way => way.hurt < NEVER && carriers(way.at).find(holds);
  const wetWorld = () => !/nether/.test(String(bot.game?.dimension));
  // Where a ladder would catch it: a wall beside a cell in which one of its next moves ends, close over the ground.
  // from: only within reach of there.
  function rung(way, from = null) {
    if (way.hurt >= NEVER) return null;
    const e = bot.entity, spots = [...(e.onGround ? [] : [e.position]), ...way.path.slice(0, -1)];
    for (let i = spots.length - 1; i >= 0; i--) {
      const p = spots[i], x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); if (p.y - way.at.y > 5) return null; if (p.y - way.at.y < 0.05) continue;
      const cell = at(x, y, z); if (!cell || cell.name !== "air" && cell.name !== "cave_air") continue;
      for (const [facing, [a, c]] of Object.entries(FACES)) {   // it hangs on the wall behind it and looks this way
        const wall = at(x - a, y, z - c), s = wall?.shapes; if (!s || s.length !== 1 || !s[0].every((v, k) => v === (k < 3 ? 0 : 1)) || /shulker|_leaves$|glowstone/.test(wall.name) || wall.interactive || CLICKS.test(wall.name)) continue;
        const gap = a > 0 ? p.x - x : a < 0 ? x + 1 - p.x : c > 0 ? p.z - z : z + 1 - p.z; if (gap < HALF + 0.1876 + 0.01) continue;   // the ladder is 3/16 thick
        const look = from && lookTo(from, wall.position.x + 0.5 + a * 0.5, y + 0.5, wall.position.z + 0.5 + c * 0.5); if (from && look.far > REACH) continue;
        return { x, y, z, facing, wall, face: new Vec3(a, 0, c), look };
      }
    }
    return null;
  }

  // ---- what it does about it
  function keys(on = {}) { for (const k of KEYS) if (bot.controlState[k] !== !!on[k]) bot.setControlState(k, !!on[k]); }
  function hold(name) {
    const i = carried(name); if (!i) return false;
    if (job.before === undefined) job.before = bot.quickBarSlot;
    if (i.slot >= 36) { if (bot.quickBarSlot !== i.slot - 36) bot.setQuickBarSlot(i.slot - 36); return true; }
    if (now() - (job.swapped || 0) > 1000) { job.swapped = now(); job.from = i.slot; Promise.resolve(bot.clickWindow(i.slot, bot.quickBarSlot, 2)).catch(() => {}); }
    return bot.heldItem?.name === name;
  }
  function restore() { if (job?.before !== undefined && bot.quickBarSlot !== job.before) try { bot.setQuickBarSlot(job.before); } catch {} }
  const tell = text => log("info", `Falling: ${text}`);
  // Which way it goes. Going straight on with something to catch it is best and quickly worked out; looking to all sides
  // takes some 30 ms, so that is done once and after that only when the way it chose stops being good.
  function choose() {
    const life = bot.health ?? 20, less = (a, b) => b.hurt < a.hurt ? b : a, straight = goes(bot.entity.yaw, false); if (!straight || straight.ticks > SOON) return;
    const tools = mayPlace() ? [wetWorld() && carried("water_bucket") && ["water", puddle], carried("ladder") && ["ladder", rung]].filter(Boolean) : [];
    const take = (way, how) => { job.way = way; job.how = how; return true; };
    const settle = ways => { const least = ways.reduce(less); if (least.hurt <= SCRATCH) return take(least, "aside"); for (const [how, test] of tools) { const way = ways.find(g => test(g)); if (way) return take(way, how); } return least.hurt <= life - SPARE && take(least, "aside"); };
    if (settle([straight])) return;
    if (job.way?.push > 0 && job.how !== "none") { const same = goes(job.way.yaw, job.way.forward, job.way.push); if (same && settle([same])) return; }
    if (job.searched !== undefined && tick - job.searched < SEARCH_AGAIN) return;
    job.searched = tick; const ways = [straight];
    for (const push of [LONGEST, 12, 5]) {   // the short ones only when nothing else helps
      for (let i = 0; i < 8; i++) { const g = goes(i * Math.PI / 4, true, push); if (g) ways.push(g); }
      if (settle(ways)) return;
    }
    take(ways.reduce(less), "none");
  }
  const lookTo = (from, x, y, z) => { const dx = x - from.x, dy = y - from.y - EYES, dz = z - from.z; return { yaw: Math.atan2(-dx, -dz), pitch: Math.atan2(dy, Math.hypot(dx, dz)), far: Math.hypot(dx, dy, dz) }; };
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  // The server gets to know the place and the look first: older versions go by the last one they were told.
  function tellPlace(p, look) {
    bot.look(look.yaw, look.pitch, true)?.catch?.(() => {});
    const deg = v => v * 180 / Math.PI, flags = { onGround: false, hasHorizontalCollision: undefined };
    bot._client.write("position_look", { x: p.x, y: p.y, z: p.z, yaw: Math.fround(deg(Math.PI - look.yaw)), pitch: Math.fround(deg(-look.pitch)), onGround: false, flags });
  }
  function pour() {
    const e = bot.entity, now_ = goes(job.way.yaw, job.way.forward, job.way.push), end = e.onGround ? e.position : now_?.at; if (!end) return;
    const c = carriers(end).find(holds); if (!c) return;
    const top = c.y + height(c.b), aim = p => lookTo(p, clamp(p.x, c.x + 0.1, c.x + 0.9), top, clamp(p.z, c.z + 0.1, c.z + 0.9));
    let from = prev, look = aim(from);
    if (look.far > REACH) {
      // So fast that no move ends within reach: the server is told one in between.
      if (!e.onGround && now_.ticks > 1) return;
      const y = top + 1.5; if (!(prev.y > y)) return; const k = (prev.y - y) / Math.max(0.01, prev.y - end.y);
      from = { x: prev.x + (end.x - prev.x) * k, y, z: prev.z + (end.z - prev.z) * k }; look = aim(from); if (look.far > REACH) return;
    }
    if (bot.heldItem?.name !== "water_bucket") return;
    tellPlace(from, look); bot.activateItem(); bot.usingHeldItem = false;
    job.done = { kind: "water", x: c.x, y: c.y + 1, z: c.z, at: tick, tries: 0, seen: false }; stats.water++;
  }
  function nail() {
    const way = goes(job.way.yaw, job.way.forward, job.way.push), p = bot.entity.position, between = { x: (prev.x + p.x) / 2, y: (prev.y + p.y) / 2, z: (prev.z + p.z) / 2 };
    let from = prev, r = way && rung(way, prev); if (way && !r && prev.y - p.y > 2) r = rung(way, from = between);   // very fast: the server is told a place in between
    if (!r || bot.heldItem?.name !== "ladder") return;
    tellPlace(from, r.look); bot._genericPlace(r.wall, r.face, { forceLook: "ignore", swingArm: "right" }).catch(() => {});
    // Its own physics have to know at once: the server's word would come too late.
    try { const B = require("prismarine-block")(bot.registry); bot.world.setBlockStateId(new Vec3(r.x, r.y, r.z), B.fromProperties(bot.registry.blocksByName.ladder.id, { facing: r.facing, waterlogged: false }, 0).stateId); } catch {}
    job.done = { kind: "ladder", x: r.x, y: r.y, z: r.z, at: tick, tries: 0, seen: true }; stats.ladder++;
  }
  // Down again: whatever it put there it takes back.
  function tidy() {
    const d = job.done, e = bot.entity, b = at(d.x, d.y, d.z), age = tick - d.at;
    if (!bot.torikHold) keys();
    if (!e.onGround && !e.isInWater && age < 100) return;
    if (d.down === undefined) d.down = tick;
    const gone = d.kind === "water" ? b?.name !== "water" : b?.name !== "ladder"; if (!gone) d.seen = true;
    if (d.kind === "ladder" && d.seen && gone && (d.free ??= tick) > tick - 14 && !bot.torikHold) return;   // the ladder it dug drops into its bag
    if (d.seen && gone || tick - d.down > 100 || !d.seen && tick - d.down > 40) {
      const left = d.seen && !gone; if (left) stats.leftBehind++;
      tell(`${d.kind === "water" ? "poured water" : "put up a ladder"} to survive ${Math.round(job.fell)} blocks, health ${Math.round(bot.health ?? 20)}${!d.seen ? "; the server didn't let it" : left ? "; couldn't take it back" : ""}`);
      return finish();
    }
    if (gone || (tick - d.down) % 8 !== 1 || d.busy) return;
    if (d.kind === "ladder") { d.busy = true; Promise.resolve(bot.dig(b, true)).catch(() => {}).finally(() => { d.busy = false; }); return; }
    if (!hold("bucket")) return;
    const look = lookTo(e.position, d.x + 0.5, d.y + 0.5, d.z + 0.5); if (look.far > REACH) return;
    tellPlace(e.position, look); bot.activateItem(); bot.usingHeldItem = false;
  }
  function finish() { restore(); if (!bot.torikHold) keys(); job = null; peak = bot.entity.position.y; }

  // Combat's NoFall looks after a fall itself. Unless this bot was hurt by one all the same: then it isn't trusted for a while.
  function noFall() {
    let mode = null; try { mode = combat()?.noFall?.(id) || null; } catch {}
    if (!mode) return false;
    if (mode !== "packet") return wetWorld() && !!carried("water_bucket");
    return now() - doubted > DOUBT_MS;
  }
  function hurtByFall(e) {   // a moment after it landed from high up
    if (landed) { if ((bot.health ?? 20) < landed.life - 0.9) { doubted = now(); landed = null; } else if (tick - landed.tick > 12) landed = null; }
    if (e.onGround && peak !== null && peak - e.position.y > 4 && !job) landed = { tick, life: bot.health ?? 20 };
  }
  const floats = () => { const e = bot.entity.effects, id = bot.registry?.effectsByName?.SlowFalling?.id; return !!e && id !== undefined && !!e[id]; };   // slow falling: no damage at all
  const busyElsewhere = () => bot.torikFlying || bot.torikSaving || bot.vehicle || bot.entity.elytraFlying || bot.isAlive === false || /creative|spectator/.test(String(bot.game?.gameMode)) || floats() || !((bot.health ?? 20) > 0);
  function onTick() {
    const e = bot.entity, p = e?.position; if (!p) return;
    tick++;
    try {
      if (switches.on.fallCatch === false || busyElsewhere()) { if (job) { restore(); job = null; } peak = p.y; return; }
      if (job?.done) return tidy();
      hurtByFall(e);
      const over = e.onGround || e.isInWater || e.isInLava || CATCHES.test(at(p.x, p.y, p.z)?.name || "");
      if (over && !(job?.how === "water" && e.onGround && prev && prev.y > p.y + 0.01)) { if (job) { if (job.how === "aside" && job.turned) { stats.steered++; tell(`steered to the side in the air and landed safely after ${Math.round(job.fell)} blocks`); } finish(); } peak = p.y; return; }
      if (peak === null || p.y > peak) peak = p.y;
      const fell = peak - p.y;
      if (!job) {
        if (fell < FROM || e.velocity.y > -0.4 || noFall()) return;
        const straight = goes(e.yaw, false); if (!straight || straight.hurt < NEVER && straight.hurt <= (bot.health ?? 20) - SPARE) return;
        if (straight.hurt >= NEVER && straight.at.y < (bot.game?.minY ?? 0)) return;   // the void: nothing to land on
        stats.falls++; job = { fell, at: tick, home: nearHome() };
        try { bot.stopDigging?.(); } catch {}
        if (bot.currentWindow) try { bot.closeWindow(bot.currentWindow); } catch {}
      }
      job.fell = Math.max(job.fell, fell);
      if ((tick - job.at) % LOOK_AGAIN === 0 && !e.onGround) choose();
      if (!job.way) return keys();
      const turn = job.way.forward && job.way.push > 0; if (turn) job.turned = true;
      if (!e.onGround) { if (turn) bot.look(job.way.yaw, 0, true)?.catch?.(() => {}); keys({ forward: turn, sprint: turn }); job.way.push--; }
      if (job.how === "water") { hold("water_bucket"); if (prev) pour(); }
      else if (job.how === "ladder") { hold("ladder"); if (prev) nail(); }
      else if (job.how === "none" && !job.told) { job.told = true; stats.helpless++; }
      if (e.onGround && !job.done) { finish(); }
    } catch (err) { if (!w.failed) { w.failed = err; log("warn", `Catching a fall went wrong: ${err.message}`); } job = null; }
    finally { prev = { x: p.x, y: p.y, z: p.z }; }
  }
  bot.on("physicsTick", onTick);
  bot.on("forcedMove", () => { peak = bot.entity?.position?.y ?? null; prev = null; if (job) { restore(); job = null; } });
  bot.on("death", () => { peak = null; prev = null; job = null; landed = null; });
  return w;
}
const CLICKS = /(chest|barrel|furnace|smoker|table|_door|_trapdoor|_gate|_button|lever|hopper|dispenser|dropper|crafter|anvil|grindstone|stonecutter|loom|lectern|composter|jukebox|note_block|beacon|command_block|_bed|candle|cake|bell|sign|spawner|respawn_anchor|cauldron|decorated_pot|bookshelf)$/;

function install(bot, opts) {
  if (!bot) return null;
  if (bot.physics) return setup(bot, opts);
  if (typeof bot.once === "function") bot.once("inject_allowed", () => { try { setup(bot, opts); } catch (e) { opts?.log?.("warn", `Catching falls wasn't set up: ${e.message}`); } });
  return null;
}
module.exports = { install, stats, SPARE, REACH, AWAY };
