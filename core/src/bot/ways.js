"use strict";
// Ways the pathfinder doesn't know (rc.131), for every bot's walks. mineflayer-pathfinder walks,
// jumps up a block and climbs ladders up. It can't get down a ladder from its top, takes an open
// door for a wall, can't swim up or out of deep water, and with the careful everyday rules a drop of
// two blocks or a gap of one is the end of the way: "No path". A bot that could fly wouldn't care;
// one that walks has to know how.
//
// (The pathfinder's maxDropDown counts from the floor two below: 1 means not even one step straight down,
// only diagonally.)
// Always: one step down, down ladders and vines and up vines, through open doors, gates and hatches; from a bank into
// water, up and down in it and out over its edge.
// Only when there is no other way at all (loose, set by walking.js for one walk): opening doors, gates
// and hatches (and shutting them again, whatever becomes of the walk), drops of two or three blocks, and a jump over a gap of
// one block. Gates and hatches stay shut with an animal or villager close by. Iron ones stay shut.
// Places that hurt (magma, campfires, cactus, berry bushes, wither roses, powder snow, fire) cost a long
// way round; only when there is none does a way lead through them.
// Under water (rc.137): a route carries along how long the bot's head has been under at each place, from the
// air it has now, and doesn't go on where that gets too long. Under water costs its time, and kelp counts as
// water like any other. On the way the bot comes up when its air runs low all the same.
// It comes up in the middle of the opening (rc.154): only jumping, a current pushed it back under the roof beside it for good.
// Nothing is ever dug or placed for it, and the rules plugins add (zones, walking areas) count here too.
//
// Longer jumps, when even that isn't enough: leaps.js.
//
// add() puts such steps among the pathfinder's own; the steps carry `torik` { kind, x, y, z, ... } and
// drive() walks them, in place of the pathfinder, until the bot is there.
const { Vec3 } = require("vec3");
const Move = require("mineflayer-pathfinder/lib/move");
const SIDES = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const FACING = { north: [0, -1], south: [0, 1], west: [-1, 0], east: [1, 0] };
const STEP_DOWN = 1, DROP = 3, STEP_MS = 7000, NEAR_BEAST = 4;
const AIR_S = 15, DIVE_S = 9, UNDER_COST = 3, SECONDS = { rise: 0.35, sink: 0.45, swim: 0.6 }, UP_AT = 7, UP_UNTIL = 18, CLICK_MS = 2000, OWED_MS = 600000, FULL_TICKS = 80;   // air: 15 seconds, shown as 20 steps, back within 4 seconds
const stats = { steps: {}, opened: 0, closed: 0, given: 0, tooLong: 0, cameUp: 0 };

const HURTS = /^(magma_block|campfire|soul_campfire|cactus|sweet_berry_bush|wither_rose|powder_snow|fire|soul_fire)$/, HURT_COST = 25;
const kinds = new WeakMap();   // registry -> what each block type is here
function kindsOf(reg) {
  let k = kinds.get(reg); if (k) return k;
  k = new Map();
  for (const b of reg.blocksArray) {
    const n = b.name, what = /_trapdoor$/.test(n) ? "hatch" : /_door$/.test(n) ? "door" : /_fence_gate$/.test(n) ? "gate" : /^(water|kelp|kelp_plant|seagrass|tall_seagrass|bubble_column)$/.test(n) ? "water" : n === "vine" ? "vine" : n === "ladder" ? "ladder" : HURTS.test(n) ? "hurts" : null;
    if (what) k.set(b.id, what);
  }
  kinds.set(reg, k); return k;
}
const propsOf = b => { try { return b.getProperties(); } catch { return {}; } };
const isOpen = p => p.open === true || p.open === "true";
const iron = b => /^iron_/.test(b.name);

function create(bot, { loose, leaping = () => false, dropping = () => 0, planning, fail, again = () => {}, log = () => {}, now = Date.now }) {
  let leaps = null; try { leaps = require("./leaps").create(bot, { on: leaping, planning, now }); } catch (e) { log("warn", `The bot walks without the longer jumps: ${e.message}`); }
  const of = b => b && b.type !== undefined ? kindsOf(bot.registry).get(b.type) : undefined;
  const isWater = b => of(b) === "water" || (b?.isWaterlogged === true && b.boundingBox === "empty");
  // Bubbles: over magma they pull down, over soul sand they push up. In them a bot can breathe, as in the game.
  const bubbles = b => b?.type !== undefined && b.type === bubbleId ? (/true/.test(propsOf(b).drag) ? "down" : "up") : null;
  const airless = b => isWater(b) && b.type !== bubbleId;
  // Air, or something a body goes through. An open hatch over a ladder is a piece of the ladder.
  const body = b => !!b && (b.safe || isWater(b));
  const bubbleId = bot.registry?.blocksByName?.bubble_column?.id;
  const snowId = bot.registry?.blocksByName?.snow?.id;
  const clear = b => b.boundingBox === "empty" || !b.position;   // room for a head; not loaded: no answer
  const openHatch = b => of(b) === "hatch" && isOpen(propsOf(b));
  function climbs(moves, b, x, y, z) {   // can the bot climb in this cell?
    const k = of(b);
    if (k === "ladder" || k === "vine") return true;
    if (!openHatch(b)) return false;
    const u = moves.getBlock({ x, y, z }, 0, -1, 0); return of(u) === "ladder" && propsOf(u).facing === propsOf(b).facing;
  }
  const beastNear = p => Object.values(bot.entities || {}).some(e => e !== bot.entity && e.position && e.type !== "player" && !/item|orb|arrow|projectile|other|object|display|boat|minecart|stand|frame/.test(`${e.type} ${e.name}`) && e.position.distanceTo(p) < NEAR_BEAST);

  // How long its head has been under water, in seconds. The server says how much air is left.
  let underTicks = 0, overTicks = 0, seen = -Infinity;
  const headUnder = () => { const p = bot.entity.position; return airless(bot.blockAt(new Vec3(Math.floor(p.x), Math.floor(p.y + 1.62), Math.floor(p.z)), false)); };
  const airLeft = () => overTicks > FULL_TICKS ? 20 : Math.min(typeof bot.oxygenLevel === "number" ? bot.oxygenLevel : 20, 20 - underTicks / 15);
  const noAir = () => Math.max(0, (20 - airLeft()) / 20 * AIR_S);
  // Each step gets the time under water up to there. Up is always allowed.
  function breath(moves, node, out) {
    let had = node.torikAir;
    for (let i = out.length - 1; i >= 0; i--) {
      const n = out[i]; if (!airless(moves.getBlock(n, 0, 1, 0))) { n.torikAir = 0; continue; }
      if (had === undefined) had = airless(moves.getBlock(node, 0, 1, 0)) ? noAir() : 0;
      n.torikAir = had + (SECONDS[n.torik?.kind] || SECONDS.swim) * (n.torik?.kind === "swim" ? Math.hypot(n.x - node.x, n.z - node.z) : 1);
      if (n.torik?.kind !== "rise") { n.cost += UNDER_COST; if (n.torikAir > DIVE_S) { out.splice(i, 1); stats.tooLong++; } }
    }
  }

  function add(moves, node, out) {
    const at = (dx, dy, dz) => moves.getBlock(node, dx, dy, dz), { x, y, z } = node, feet = at(0, 0, 0), below = at(0, -1, 0);
    const push = (dx, dy, dz, cost, kind, more, parkour = false) => {
      const b = at(dx, dy, dz); if (!b.position) return;
      cost += moves.exclusionStep(b) + moves.getNumEntitiesAt(node, dx, dy, dz) * moves.entityCost; if (!(cost <= 100)) return;
      const m = new Move(x + dx, y + dy, z + dz, node.remainingBlocks, cost, [], [], parkour);
      if (kind) m.torik = { kind, x: x + dx, y: y + dy, z: z + dz, ...more };
      out.push(m);
    };
    // The pathfinder takes an open hatch, door or gate for a block to stand on. And an open hatch stands
    // upright on the side it hangs from: no way through there, in or out.
    const upright = openHatch(feet) && FACING[propsOf(feet).facing];
    for (let i = out.length - 1; i >= 0; i--) {
      const n = out[i], f = moves.getBlock(n, 0, -1, 0), k = of(f);
      if (upright && !n.torik && n.y <= y && n.x - x === -upright[0] && n.z - z === -upright[1]) { out.splice(i, 1); continue; }
      if (k === "hurts" || of(moves.getBlock(n, 0, 0, 0)) === "hurts") n.cost += HURT_COST;
      else if (k !== undefined && !n.toPlace.length && (k === "door" || (k === "hatch" || k === "gate") && isOpen(propsOf(f)))) out.splice(i, 1);
    }

    // Round a corner onto a ladder, or off one, the pathfinder steps over the open cell beside it: that needs a floor, or it is a jump (leaps.js).
    const floor = b => b.physical && !b.climbable, hangs = climbs(moves, feet, x, y, z) && !floor(below);
    const beside = (dx, dz) => at(dx, 1, dz).safe && (at(dx, 0, dz).safe && floor(at(dx, -1, dz)) || at(dx, 2, dz).safe && floor(at(dx, 0, dz)));
    for (let i = out.length - 1; i >= 0; i--) {
      const n = out[i], a = n.x - x, c = n.z - z;
      if (a && c && Math.abs(a) === 1 && Math.abs(c) === 1 && !n.torik && !n.toBreak.length && !n.toPlace.length && (hangs || at(a, 0, c).climbable) && !beside(a, 0) && !beside(0, c)) out.splice(i, 1);
      // Straight onto one: to the middle of its cell. The pathfinder heads for the ladder itself, and coming from the side the bot got stuck on its edge.
      else if (!n.torik && !n.toBreak.length && !n.toPlace.length && Math.abs(a) + Math.abs(c) === 1 && of(at(a, 0, c)) === "ladder" && (n.y === y || n.y === y + 1)) n.torik = { kind: n.y === y ? "onto" : "climb", x: n.x, y: n.y, z: n.z };
    }

    // Snow: the pathfinder takes it for air. But the bot stands on top of it, has to jump for more than half a
    // block of it, can't step onto any with leaves right over its head, and can't squeeze past a deep one.
    const snow = b => b.type === snowId && b.height > b.position.y, wet = isWater(feet), stand = wet ? y : snow(feet) ? feet.height : below.physical ? below.height : y;
    for (let i = out.length - 1; i >= 0; i--) {
      const n = out[i], a = n.x - x, c = n.z - z; if (n.torik || n.toBreak.length || n.toPlace.length) continue;
      const b = moves.getBlock(n, 0, 0, 0), up = b.height - stand;
      const h = n.y > y ? 1 : 0, reach = h ? 1.2 : 0.6;
      const past = (dx, dz) => { const s = at(dx, h, dz); return s.safe && at(dx, h + 1, dz).safe && (!snow(s) || s.height - stand < 0.01 || s.height - stand <= reach && clear(at(dx, h + 2, dz))); };
      if (snow(b) && (up > 1.2 || up > 0.6 && !clear(at(0, 2, 0)) || up > 0.01 && !clear(moves.getBlock(n, 0, 2, 0))) || !wet && a && c && (snow(at(a, h, 0)) || snow(at(0, h, c))) && !past(a, 0) && !past(0, c)) out.splice(i, 1);
    }

    if (isWater(feet)) {
      const up = at(0, 1, 0);
      const pull = bubbles(feet) || bubbles(up);
      if (isWater(up)) { if (body(at(0, 2, 0)) && pull !== "down") push(0, 1, 0, 1.2, "rise"); }   // against the pull it gets nowhere: out to the side first
      else if (body(up) && body(at(0, 2, 0))) for (const [a, c] of SIDES) { const e = at(a, 0, c); if (e.physical && e.height <= y + 1.01 && at(a, 1, c).safe && at(a, 2, c).safe && !isWater(at(a, 1, c)) && at(a, 1, c).height <= y + 1.2) push(a, 1, c, 3, "out"); }
      if (isWater(below) && bubbles(feet) !== "up" && bubbles(below) !== "up") push(0, -1, 0, 3, "sink");
      // Kelp and seagrass: the pathfinder takes them for air and finds no floor in them.
      for (const [a, c] of SIDES) { const e = at(a, 0, c), o = at(a, 1, c); if (isWater(e) && !e.liquid && body(o) && !out.some(n => n.x === x + a && n.y === y && n.z === z + c)) push(a, 0, c, 1); }
      if (!feet.liquid) for (const n of out) if (!n.torik) n.cost += moves.liquidCost;
      for (const n of out) if (bubbles(moves.getBlock(n, 0, 0, 0)) === "down") n.cost += 6;
      // Under water it keeps its depth; the pathfinder would float up. Also a step up or down, and into a
      // dry place, such as one it has just dug out. Further down in one step it can't get at all.
      for (let i = out.length - 1; i >= 0; i--) {
        const n = out[i]; if (n.torik || n.x === x && n.z === z || n.toPlace.length || n.parkour) continue;
        if (n.y < y - 1 && isWater(moves.getBlock(n, 0, 0, 0))) out.splice(i, 1);
        else if (Math.abs(n.y - y) <= 1 && (isWater(up) || isWater(moves.getBlock(n, 0, 1, 0)))) { n.torik = { kind: "swim", x: n.x, y: n.y, z: n.z }; n.cost += 1; }
      }
    } else for (const [a, c] of SIDES) if (isWater(at(a, -1, c)) && at(a, 0, c).safe && at(a, 1, c).safe && !isWater(at(a, 0, c))) push(a, -1, c, 2);

    // Up and down what can be climbed.
    const here = climbs(moves, feet, x, y, z), under = climbs(moves, below, x, y - 1, z);
    if (under && !isWater(feet)) push(0, -1, 0, 1.3, "down");
    const lid = at(0, 1, 0), over = at(0, 2, 0), shut = b => loose() && of(b) === "hatch" && !isOpen(propsOf(b)) && !iron(b) && !beastNear(b.position);
    if (here && (of(feet) !== "ladder" || of(lid) === "hatch" || of(over) === "hatch")) {
      const lidShut = shut(lid) && of(feet) === "ladder" && propsOf(lid).facing === propsOf(feet).facing, overShut = shut(over);
      if ((lidShut || body(lid) || climbs(moves, lid, x, y + 1, z)) && (overShut || body(over) || openHatch(over)))
        push(0, 1, 0, lidShut || overShut ? 6 : 1.3, "climb", lidShut ? { hatch: [x, y + 1, z] } : overShut ? { hatch: [x, y + 2, z] } : null);
    }
    for (const [a, c] of SIDES) if (at(a, 1, c).safe && (at(a, 0, c).safe || openHatch(at(a, 0, c)) && climbs(moves, at(a, 0, c), x + a, y, z + c) && !(FACING[propsOf(at(a, 0, c)).facing] || []).every((v, i) => v === [a, c][i])) && climbs(moves, at(a, -1, c), x + a, y - 1, z + c) && !at(a, 0, c).climbable) push(a, -1, c, 1.6, "onto");

    // Doors and gates: straight through to the block behind.
    for (const [a, c] of SIDES) {
      const d = at(a, 0, c), k = of(d); if (k !== "door" && k !== "gate") continue;
      const p = propsOf(d), f = FACING[p.facing]; if (!f) continue;
      const along = Math.abs(f[0]) === Math.abs(a), open = isOpen(p); if (k === "gate" && !along) continue;
      if (k === "door" ? of(at(a, 1, c)) !== "door" : !at(a, 1, c).safe) continue;
      const toggle = open !== along;
      if (toggle && (!loose() || iron(d) || (k === "gate" && beastNear(d.position)))) continue;
      const fl = at(a, -1, c); if (!fl.physical) continue;
      for (const dy of [0, -1]) if (at(2 * a, dy - 1, 2 * c).physical && at(2 * a, dy, 2 * c).safe && at(2 * a, dy + 1, 2 * c).safe && (!dy || at(2 * a, 1, 2 * c).safe)) {
        const cost = moves.exclusionStep(d); if (cost < 100) push(2 * a, dy, 2 * c, 3 + cost + (toggle ? 8 : 0), "door", { door: [x + a, y, z + c], wants: along, toggle }); break;
      }
    }
    // Straight down over an edge: one step always, further only when nothing else leads there, and more than three
    // blocks only for a bot that is stuck up somewhere.
    const deep = loose() ? Math.max(DROP, dropping()) : STEP_DOWN;
    if (!isWater(feet) && moves.maxDropDown <= deep) for (const [a, c] of SIDES) {
      if (!at(a, 1, c).safe || !at(a, 0, c).safe) continue;
      for (let d = 1; d <= deep && at(a, -d, c).safe && !at(a, -d, c).climbable && !isWater(at(a, -d, c)); d++) { const f = at(a, -d - 1, c); if (f.physical) { const k = of(f); if (k === undefined || k === "hatch" && !isOpen(propsOf(f))) push(a, -d, c, d > DROP ? 6 * (d - 1) : d > 1 ? 6 : 1); break; } }
    }
    breath(moves, node, out);
    if (!loose()) return out;

    // Standing on a shut hatch with a ladder underneath.
    if (shut(below) && of(at(0, -2, 0)) === "ladder" && propsOf(below).facing === propsOf(at(0, -2, 0)).facing) push(0, -2, 0, 11, "down", { hatch: [x, y - 1, z] });
    // A jump over one block.
    const { allowSprinting, allowParkour } = moves, extra = [];
    try {
      if (!allowParkour && allowSprinting && !isWater(feet)) { moves.allowSprinting = false; for (const [a, c] of SIDES) moves.getMoveParkourForward(node, { x: a, z: c }, extra); }
    } finally { moves.allowSprinting = allowSprinting; }
    for (const m of extra) { m.cost += 12 + moves.exclusionStep(moves.getBlock(m, 0, 0, 0)); if (m.cost <= 100) out.push(m); }
    return leaps && leaping() ? leaps.add(moves, node, out) : out;
  }

  // ---- walking such a step
  let cur = null, busy = false;
  const flat = t => Math.hypot(t.x + 0.5 - bot.entity.position.x, t.z + 0.5 - bot.entity.position.z);
  const keys = on => { for (const k of ["forward", "back", "left", "right", "jump", "sprint", "sneak"]) bot.setControlState(k, !!on[k]); };
  const face = (x, z) => bot.look(Math.atan2(-x, -z), 0);
  const towards = (t, on = {}, close = 0.2) => { const dx = t.x + 0.5 - bot.entity.position.x, dz = t.z + 0.5 - bot.entity.position.z, far = Math.hypot(dx, dz) > close; if (far) face(dx, dz); keys({ forward: far, ...on }); };
  const block = ([x, y, z]) => bot.blockAt(new Vec3(x, y, z), false);
  // Each door, gate and hatch it turned is put back as it was found, also when the walk is broken off, given up or
  // led elsewhere: as soon as the way doesn't need it any more and nobody stands in it, or when it comes by again.
  const owed = new Map();   // "x,y,z" -> { p, open: as it was found, ... }
  const inIt = (e, [x, y, z]) => Math.abs(e.position.x - x - 0.5) < 0.85 && Math.abs(e.position.z - z - 0.5) < 0.85 && e.position.y < y + 2 && e.position.y + 1.9 > y;
  const uses = (n, p) => { const t = n.torik, d = t?.door || t?.hatch; return d && d.every((v, i) => v === p[i]) || Math.floor(n.x) === p[0] && Math.floor(n.z) === p[2] && Math.abs(n.y - p[1]) <= 2; };
  // Each tick, also without a goal. true: it is shutting one, the walk waits a moment.
  function settle(route) {
    if (!owed.size) return false;
    if (busy) return !cur;
    if (bot.torikHold || bot.currentWindow || bot.targetDigBlock || bot.usingHeldItem || bot.controlState.sneak || bot.pathfinder?.isMining?.() || bot.pathfinder?.isBuilding?.()) return false;
    const me = bot.entity.position, t = now();
    for (const [k, o] of owed) {
      if (t - o.at > OWED_MS || o.tries >= 5) { owed.delete(k); continue; }
      const [x, y, z] = o.p; if (Math.hypot(me.x - x - 0.5, me.y + 1.62 - y - 0.5, me.z - z - 0.5) > 4.2) { o.free = 0; continue; }
      const b = block(o.p); if (!b) continue;
      if (!of(b) || isOpen(propsOf(b)) === o.open && t - o.asked > 300) { owed.delete(k); continue; }
      if (route.slice(0, 4).some(n => uses(n, o.p)) || Object.values(bot.entities || {}).some(e => e.position && inIt(e, o.p))) { o.free = 0; continue; }
      if (isOpen(propsOf(b)) === o.want) o.asked = 0;   // the last click has been heard
      if (!(o.free ||= t) || t - o.free < 200 || t - o.asked < CLICK_MS) continue;
      cur = null; o.tries++; keys({}); turned(o.p, o.open); return true;
    }
    return false;
  }
  // Open or shut, whichever is wanted. true: it is so now.
  function turned(p, want) {
    const b = block(p); if (!b || !of(b)) return true;   // gone: nothing in the way
    if (isOpen(propsOf(b)) === want) return true;
    const k = p.join(","); let o = owed.get(k); if (!o) owed.set(k, o = { p, open: !want, at: now(), asked: 0, free: 0, tries: 0 });
    if (!busy && now() - o.asked > CLICK_MS) {
      o.asked = now(); o.want = want; busy = true;
      const me = bot.entity.position, dx = me.x - p[0] - 0.5, dz = me.z - p[2] - 0.5, dy = me.y + 1.6 - p[1];
      const side = of(b) === "hatch" ? new Vec3(0, dy > 1 ? 1 : -1, 0) : Math.abs(dx) > Math.abs(dz) ? new Vec3(Math.sign(dx), 0, 0) : new Vec3(0, 0, Math.sign(dz));
      (async () => { try { await require("../shared/hands").holdSafe(bot); } catch {} if (bot.controlState.sneak) bot.setControlState("sneak", false); await bot.activateBlock(b, side); stats[want ? "opened" : "closed"]++; })().catch(() => {}).finally(() => { busy = false; });
    }
    return false;
  }
  function arrived(t) {
    const y = bot.entity.position.y, off = flat(t);
    switch (t.kind) {
      case "rise": return off < 0.35 && y > t.y - 0.35;
      case "sink": return off < 0.35 && y < t.y + 0.6;
      case "swim": return off < 0.35 && Math.abs(y - t.y) < 0.75;
      case "climb": return off < 0.35 && y > t.y - 0.05;
      case "down": case "onto": return off < 0.35 && y < t.y + 0.5;
      case "out": return off < 0.35 && Math.abs(y - t.y) < 0.6 && bot.entity.onGround;
      default: return off < 0.3 && Math.abs(y - t.y) < 0.6;
    }
  }
  // Down in water: a bot that does nothing sinks half a block a second. Sneaking pulls a player down, as here.
  const dive = () => { if (bot.entity.isInWater && !bot.entity.onGround) { bot.setControlState("sneak", true); bot.entity.velocity.y -= 0.04; } };
  // Short of air on a walk: straight up, a few breaths, and the way is planned anew. It fills up before a dive, too.
  let rising = null, lastUp = -Infinity;   // { x, z }: the column it comes up in
  const openAbove = (x, z, deep = 24) => { let y = Math.floor(bot.entity.position.y + 1.62); const top = y + deep; while (y < top && isWater(block([x, y, z]))) y++; return body0(block([x, y, z])); };
  // Up in the middle of its column. A current can push it back under the roof beside that, or its edge catch the head.
  const up = c => { const dx = c.x + 0.5 - bot.entity.position.x, dz = c.z + 0.5 - bot.entity.position.z, far = Math.hypot(dx, dz) > 0.12; if (far) face(dx, dz); keys({ jump: true, forward: far }); };
  function breathe(route) {
    if (now() - seen > 500) underTicks = overTicks = 0;
    seen = now();
    if (!bot.entity.isInWater && !rising) { underTicks = 0; overTicks++; return false; }
    const under = headUnder(); underTicks = under ? underTicks + 1 : 0; overTicks = under ? 0 : overTicks + 1;
    if (!rising) {
      if (!under) { if (!(route[0]?.torikAir > 0) || airLeft() >= UP_UNTIL) return false; keys({ jump: true }); return true; }
      if (airLeft() > UP_AT) return false;
      const p = bot.entity.position, x = Math.floor(p.x), z = Math.floor(p.z);
      if (!openAbove(x, z) || route[0]?.torikAir === 0) return false;   // a roof over it, or the next step is out anyway
      rising = { x, z }; stats.cameUp++;
      if (now() - lastUp < 60000 && route[0]?.hash) fail(route[0]);   // twice in a row: not that way again so soon
      lastUp = now();
    }
    // Bobbing at the surface it is out of the water for moments; that isn't the end of it.
    if (bot.entity.onGround && !under || !under && airLeft() >= UP_UNTIL) { rising = null; keys({}); again(); return false; }
    // Out of that column, and there is a roof here: on along the way, which leads out.
    const p = bot.entity.position;
    if (under && (Math.floor(p.x) !== rising.x || Math.floor(p.z) !== rising.z)) { const x = Math.floor(p.x), z = Math.floor(p.z); if (openAbove(x, z)) rising = { x, z }; else if (Math.hypot(p.x - rising.x - 0.5, p.z - rising.z - 0.5) > 1.2) { rising = null; return false; } }
    up(rising); return true;
  }
  const body0 = b => !!b && b.boundingBox === "empty";
  function drive(t) {
    const p = bot.entity.position;
    if (t.kind === "rise") return towards(t, { jump: true });
    if (t.kind === "sink") { towards(t); return dive(); }
    if (t.kind === "swim") { towards(t, { jump: bot.entity.isInWater && p.y < t.y + 0.1 }); if (p.y > t.y + 0.6) dive(); return; }
    if (t.kind === "out") return towards(t, { jump: bot.entity.isInWater || !bot.entity.onGround }, 0.1);
    if (t.kind === "climb") {
      if (t.hatch) turned(t.hatch, true);   // it climbs on meanwhile, and waits with its head at the hatch
      const b = block([t.x, Math.floor(p.y + 0.01), t.z]) || {}, pr = propsOf(b), f = FACING[pr.facing], side = f ? [-f[0], -f[1]] : Object.entries(FACING).find(([n]) => pr[n] === true || pr[n] === "true")?.[1];
      // Vines that hang free have nothing behind them: pushing against it, the bot walked out of them and fell.
      const wall = side && [0, 1].some(d => block([t.x + side[0], Math.floor(p.y + 0.01) + d, t.z + side[1]])?.shapes?.length);
      if (flat(t) > 0.45 || !wall) return towards(t, { jump: true }, 0.12);
      face(side[0], side[1]); return keys({ forward: true, jump: true });
    }
    if (t.kind === "down") { if (t.hatch && !turned(t.hatch, true)) return keys({}); return towards(t, {}, bot.entity.onGround ? 0.1 : 0.3); }
    if (t.kind === "onto") return towards(t, { sneak: false }, 0.15);
    if (t.kind === "door") {
      const [x, y, z] = t.door, a = Math.sign(t.x - x), c = Math.sign(t.z - z), aside = a ? p.z - z - 0.5 : p.x - x - 0.5, gone = a ? (p.x - x - 0.5) * a : (p.z - z - 0.5) * c;
      // In front of it: to the middle first, so the bot fits through.
      if (gone < -0.75 && Math.abs(aside) > 0.12) return towards({ x: x - a, z: z - c, y }, { sneak: true }, 0.08);
      if (gone < 0.6 && !(gone > -0.55) && !turned(t.door, t.wants)) return keys({});
      return towards(t, {}, 0.1);
    }
  }
  // Called each tick before the pathfinder. true: this step is walked here, the pathfinder waits.
  const mid = v => Number.isInteger(v) ? v + 0.5 : v, leapNext = route => route.length > 1 && route[1].torik?.kind === "leap";
  function step(route) {
    // In front of a longer jump: the pathfinder would jump right away, in the tick in which it gets there.
    { const a = route[0], p = bot.entity.position; if (leapNext(route) && !a.torik && !a.toBreak?.length && !a.toPlace?.length && Math.abs(mid(a.x) - p.x) < 0.45 && Math.abs(mid(a.z) - p.z) < 0.45 && Math.abs(a.y - p.y) < 0.6) route.shift(); }
    const n = route[0], t = n?.torik;
    // What there is to dig or place on the way, the pathfinder does first.
    if (!t || n.toBreak?.length || n.toPlace?.length || bot.pathfinder?.isMining?.() || bot.pathfinder?.isBuilding?.()) { cur = null; return false; }
    if (cur?.node?.hash !== n.hash) { cur = { node: n, since: now() }; stats.steps[t.kind] = (stats.steps[t.kind] || 0) + 1; }
    n.x = t.x + 0.5; n.y = t.y; n.z = t.z + 0.5;   // the pathfinder moved it to the top of a ladder's or door's own shape
    if (busy) return true;
    if (t.kind === "leap") {   // a longer jump: leaps.js
      const how = leaps ? leaps.drive(t, cur.since) : "fail"; if (how === "there") { cur = null; if (route.length > 1) route.shift(); else n.torik = undefined; return true; }
      if (how === "fail" || now() - cur.since > STEP_MS && !leaps.busy()) { cur = null; stats.given++; fail(n); }
      return true;
    }
    if (arrived(t)) {
      // What it opened it shuts again behind it.
      if (t.toggle && (cur.shut ||= now()) && now() - cur.shut < 2500 && !turned(t.door, !t.wants)) { keys({}); return true; }
      cur = null; if (!leapNext(route)) return false;
      route.shift(); return true;
    }
    if (now() - cur.since > STEP_MS + (t.toggle || t.hatch ? 3000 : 0)) { cur = null; stats.given++; fail(n); return true; }
    drive(t); return true;
  }
  // No way from under water: up to where it can breathe, and then it's worth another look. True when it got there.
  async function surface() {
    const at = () => ({ x: Math.floor(bot.entity.position.x), z: Math.floor(bot.entity.position.z) }), open = () => { const c = at(); return openAbove(c.x, c.z, 40); };
    const from = now(), start = bot.entity?.position?.y; let tries = 0, col = bot.entity?.position && at();
    if (!bot.entity?.isInWater || !headUnder() || !open()) return false;
    try {
      while (now() - from < 20000 && bot.entity?.isInWater && !bot.torikHold && !bot.pathfinder?.goal) {
        if (!headUnder() && bot.entity.position.y > start + 0.8) return true;
        if (open()) col = at(); else if (++tries > 40) return false;
        up(col); await new Promise(done => setTimeout(done, 50));
      }
      return !!bot.entity && !bot.torikHold && !bot.pathfinder?.goal && !headUnder();
    } finally { if (!bot.torikHold) keys({}); }
  }
  return { add, step, breathe, surface, settle, owed, leaps };
}
module.exports = { create, stats, DROP };
