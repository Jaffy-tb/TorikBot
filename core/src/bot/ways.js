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
// and hatches (and closing them behind the bot), drops of two or three blocks, and a jump over a gap of
// one block. Gates and hatches stay shut with an animal or villager close by. Iron ones stay shut.
// Places that hurt (magma, campfires, cactus, berry bushes, wither roses, powder snow, fire) cost a long
// way round; only when there is none does a way lead through them.
// Nothing is ever dug or placed for it, and the rules plugins add (zones, walking areas) count here too.
//
// add() puts such steps among the pathfinder's own; the steps carry `torik` { kind, x, y, z, ... } and
// drive() walks them, in place of the pathfinder, until the bot is there.
const { Vec3 } = require("vec3");
const Move = require("mineflayer-pathfinder/lib/move");
const SIDES = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const FACING = { north: [0, -1], south: [0, 1], west: [-1, 0], east: [1, 0] };
const STEP_DOWN = 1, DROP = 3, STEP_MS = 7000, NEAR_BEAST = 4;
const stats = { steps: {}, opened: 0, closed: 0, given: 0 };

const HURTS = /^(magma_block|campfire|soul_campfire|cactus|sweet_berry_bush|wither_rose|powder_snow|fire|soul_fire)$/, HURT_COST = 25;
const kinds = new WeakMap();   // registry -> what each block type is here
function kindsOf(reg) {
  let k = kinds.get(reg); if (k) return k;
  k = new Map();
  for (const b of reg.blocksArray) {
    const n = b.name, what = /_trapdoor$/.test(n) ? "hatch" : /_door$/.test(n) ? "door" : /_fence_gate$/.test(n) ? "gate" : /^(water|kelp|kelp_plant|seagrass|tall_seagrass)$/.test(n) ? "water" : n === "vine" ? "vine" : n === "ladder" ? "ladder" : HURTS.test(n) ? "hurts" : null;
    if (what) k.set(b.id, what);
  }
  kinds.set(reg, k); return k;
}
const propsOf = b => { try { return b.getProperties(); } catch { return {}; } };
const isOpen = p => p.open === true || p.open === "true";
const iron = b => /^iron_/.test(b.name);

function create(bot, { loose, fail, log = () => {}, now = Date.now }) {
  const of = b => b && b.type !== undefined ? kindsOf(bot.registry).get(b.type) : undefined;
  const isWater = b => of(b) === "water" || (b?.isWaterlogged === true && b.boundingBox === "empty");
  // Air, or something a body goes through. An open hatch over a ladder is a piece of the ladder.
  const body = b => !!b && (b.safe || isWater(b));
  const openHatch = b => of(b) === "hatch" && isOpen(propsOf(b));
  function climbs(moves, b, x, y, z) {   // can the bot climb in this cell?
    const k = of(b);
    if (k === "ladder" || k === "vine") return true;
    if (!openHatch(b)) return false;
    const u = moves.getBlock({ x, y, z }, 0, -1, 0); return of(u) === "ladder" && propsOf(u).facing === propsOf(b).facing;
  }
  const beastNear = p => Object.values(bot.entities || {}).some(e => e !== bot.entity && e.position && e.type !== "player" && !/item|orb|arrow|projectile|other|object|display|boat|minecart|stand|frame/.test(`${e.type} ${e.name}`) && e.position.distanceTo(p) < NEAR_BEAST);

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

    if (isWater(feet)) {
      const up = at(0, 1, 0);
      if (isWater(up)) { if (body(at(0, 2, 0))) push(0, 1, 0, 1.2, "rise"); }
      else if (body(up) && body(at(0, 2, 0))) for (const [a, c] of SIDES) { const e = at(a, 0, c); if (e.physical && e.height <= y + 1.01 && at(a, 1, c).safe && at(a, 2, c).safe && !isWater(at(a, 1, c))) push(a, 1, c, 3, "out"); }
      if (isWater(below)) push(0, -1, 0, 2, "sink");
      // Under water it keeps its depth; the pathfinder would float up. Also a step up or down, and into a
      // dry place, such as one it has just dug out.
      if (isWater(up)) for (const n of out) if (!n.torik && (n.x !== x || n.z !== z) && Math.abs(n.y - y) <= 1 && !n.toPlace.length && !n.parkour) { n.torik = { kind: "swim", x: n.x, y: n.y, z: n.z }; n.cost += 1; }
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
    // Straight down over an edge: one step always, further only when nothing else leads there.
    const deep = loose() ? DROP : STEP_DOWN;
    if (!isWater(feet) && moves.maxDropDown <= deep) for (const [a, c] of SIDES) {
      if (!at(a, 1, c).safe || !at(a, 0, c).safe) continue;
      for (let d = 1; d <= deep && at(a, -d, c).safe && !at(a, -d, c).climbable && !isWater(at(a, -d, c)); d++) { const f = at(a, -d - 1, c); if (f.physical) { const k = of(f); if (k === undefined || k === "hatch" && !isOpen(propsOf(f))) push(a, -d, c, d > 1 ? 6 : 1); break; } }
    }
    if (!loose()) return out;

    // Standing on a shut hatch with a ladder underneath.
    if (shut(below) && of(at(0, -2, 0)) === "ladder" && propsOf(below).facing === propsOf(at(0, -2, 0)).facing) push(0, -2, 0, 11, "down", { hatch: [x, y - 1, z] });
    // A jump over one block.
    const { allowSprinting, allowParkour } = moves, extra = [];
    try {
      if (!allowParkour && allowSprinting && !isWater(feet)) { moves.allowSprinting = false; for (const [a, c] of SIDES) moves.getMoveParkourForward(node, { x: a, z: c }, extra); }
    } finally { moves.allowSprinting = allowSprinting; }
    for (const m of extra) { m.cost += 12 + moves.exclusionStep(moves.getBlock(m, 0, 0, 0)); if (m.cost <= 100) out.push(m); }
    return out;
  }

  // ---- walking such a step
  let cur = null, busy = false;
  const flat = t => Math.hypot(t.x + 0.5 - bot.entity.position.x, t.z + 0.5 - bot.entity.position.z);
  const keys = on => { for (const k of ["forward", "back", "left", "right", "jump", "sprint", "sneak"]) bot.setControlState(k, !!on[k]); };
  const face = (x, z) => bot.look(Math.atan2(-x, -z), 0);
  const towards = (t, on = {}, close = 0.2) => { const dx = t.x + 0.5 - bot.entity.position.x, dz = t.z + 0.5 - bot.entity.position.z, far = Math.hypot(dx, dz) > close; if (far) face(dx, dz); keys({ forward: far, ...on }); };
  const block = ([x, y, z]) => bot.blockAt(new Vec3(x, y, z), false);
  // Open or shut, whichever is wanted. true: it is so now.
  function turned(p, want) {
    const b = block(p); if (!b || !of(b)) return true;   // gone: nothing in the way
    if (isOpen(propsOf(b)) === want) return true;
    if (!busy && now() - (cur.asked || 0) > 1200) {
      cur.asked = now(); busy = true;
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
  function drive(t) {
    const p = bot.entity.position;
    if (t.kind === "rise") return towards(t, { jump: true });
    if (t.kind === "sink") return towards(t);
    if (t.kind === "swim") return towards(t, { jump: bot.entity.isInWater && p.y < t.y + 0.1 });
    if (t.kind === "out") return towards(t, { jump: bot.entity.isInWater || !bot.entity.onGround }, 0.1);
    if (t.kind === "climb") {
      if (t.hatch) turned(t.hatch, true);   // it climbs on meanwhile, and waits with its head at the hatch
      const b = block([t.x, Math.floor(p.y + 0.01), t.z]) || {}, pr = propsOf(b), f = FACING[pr.facing], side = f ? [-f[0], -f[1]] : Object.entries(FACING).find(([n]) => pr[n] === true || pr[n] === "true")?.[1];
      if (flat(t) > 0.45 || !side) return towards(t, { jump: true });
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
  function step(route) {
    const n = route[0], t = n?.torik;
    // What there is to dig or place on the way, the pathfinder does first.
    if (!t || n.toBreak?.length || n.toPlace?.length || bot.pathfinder?.isMining?.() || bot.pathfinder?.isBuilding?.()) { cur = null; return false; }
    if (cur?.node?.hash !== n.hash) { cur = { node: n, since: now() }; stats.steps[t.kind] = (stats.steps[t.kind] || 0) + 1; }
    n.x = t.x + 0.5; n.y = t.y; n.z = t.z + 0.5;   // the pathfinder moved it to the top of a ladder's or door's own shape
    if (busy) return true;
    if (arrived(t)) {
      // What it opened it shuts again behind it.
      if (t.toggle && (cur.shut ||= now()) && now() - cur.shut < 2500 && !turned(t.door, !t.wants)) { keys({}); return true; }
      cur = null; return false;
    }
    if (now() - cur.since > STEP_MS + (t.toggle || t.hatch ? 3000 : 0)) { cur = null; stats.given++; fail(n); return true; }
    drive(t); return true;
  }
  return { add, step };
}
module.exports = { create, stats, DROP };
