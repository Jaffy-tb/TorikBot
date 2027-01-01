"use strict";
// Longer jumps for walks that have no other way (rc.189), for every bot: with a run-up over gaps of up to four
// blocks, round a corner, down to a lower place, and onto a ladder or vines to climb on. ways.js knows the steps
// around it and one block of gap; this comes last, once a walk found no way with all of those (walking.js: leaping).
//
// add() only looks at the blocks: a floor or a ladder within reach and room to fly there. Whether the bot really gets
// there, solve() tells by trying the jump with the bot's own physics: from how far it runs, when it jumps, and how it
// turns in the air. walking.js asks check() about each jump of the route it found, and plans again without those that
// don't work. The walk then only takes jumps tried out this way. In front of the jump the bot tries once more from where it really stands, and in the run-up each tick:
// as soon as it wouldn't come down on the other side, it stops before the edge.
// Over lava, the void or a fall that would kill it has to work a tick earlier or later as well.
// Nothing is dug or placed. Written for TorikBot from how the game behaves.
const { Vec3 } = require("vec3");
const Move = require("mineflayer-pathfinder/lib/move");
const { PlayerState } = require("prismarine-physics");
const UP = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false };
const HALF = 0.3, FAR = 5, DOWN = 1, COST = 14, RUN_TICKS = 24, AIR_TICKS = 34, SETTLE = 6, GLIDE = 10, LOW_REACH = 0.6, EDGE = 0.79, FIRM = 0.72, AVOID = 50, KEEP_MS = 20000, PROVEN_MS = 300000, MOST = 4000;
const REACH = { 1: 2.6, 0: 3.6, [-1]: 4 };   // from the edge of one block to the edge of the other, about; solve() has the last word
const TURNS = [0, 0.25, -0.25, 0.5, -0.5, 0.8, -0.8], LATER = [0, 4, 8];
const CLIMB = /^(ladder|vine)$/, BAD = /^(lava|fire|soul_fire|magma_block|campfire|soul_campfire|cactus|sweet_berry_bush|wither_rose|powder_snow|cobweb)$/;
const stats = { planned: 0, refused: 0, jumped: 0, landed: 0, stopped: 0, missed: 0, tries: 0 };
const OFFSETS = [];
for (let a = -FAR; a <= FAR; a++) for (let c = -FAR; c <= FAR; c++) {
  const far = Math.hypot(a, c), need = Math.hypot(Math.max(0, Math.abs(a) - 1.6), Math.max(0, Math.abs(c) - 1.6));   // both ends hang over their block's edge by up to 0.3
  if (need <= REACH[-DOWN]) OFFSETS.push({ a, c, far, need });
}

function create(bot, { on, planning = () => true, now = Date.now }) {
  const world = { getBlock: q => bot.blockAt(q, false) }, at = (x, y, z) => bot.blockAt(new Vec3(x, y, z), false);
  const top = b => Math.max(0, ...(b?.shapes || []).map(s => s[4]));
  const floorAt = (x, y, z) => { const b = at(x, y - 1, z); return !!b && b.shapes?.length > 0 && Math.abs(top(b) - 1) < 0.07 && !BAD.test(b.name); };
  const free = (x, y, z) => { const b = at(x, y, z); return !!b && !b.shapes?.length && !BAD.test(b.name) && b.name !== "water"; };
  const refused = new Map();   // "from>to" -> until
  const name = (f, t) => `${f.x},${f.y},${f.z}>${t.x},${t.y},${t.z}`;
  const no = (f, t) => { const u = refused.get(name(f, t)); return u !== undefined && u > now(); };
  function refuse(f, t) { stats.refused++; if (refused.size > MOST) refused.clear(); refused.set(name(f, t), now() + KEEP_MS); found.delete(name(f, t)); }

  // Room to fly: straight, or in a bow to one side of a corner. The way it goes: "straight" with room for the whole
  // body, else "turn" (solve() then tries turns too), or null.
  function room(blockOf, a, c, dy, head) {   // head: how high it has to be free
    const far = Math.hypot(a, c) || 1, n = Math.ceil(far / 0.4);
    const clear = (bow, wide = 0) => {
      for (let i = 1; i < n; i++) {
        const k = i / n, side = 4 * k * (1 - k) * bow + wide, x = Math.floor(0.5 + a * k - c / far * side), z = Math.floor(0.5 + c * k + a / far * side), low = k < 0.25 || k > 0.75 ? Math.min(1, dy + 1) : 1;
        if (!x && !z || x === a && z === c) continue;
        for (let h = Math.max(low, k > 0.5 ? dy : 0); h <= head; h++) { const b = blockOf(x, h, z); if (!b.position || b.shapes?.length || BAD.test(b.name)) return false; }
      }
      return true;
    };
    return clear(0) ? clear(0, 0.31) && clear(0, -0.31) ? "straight" : "turn" : clear(1.3) || clear(-1.3) ? "turn" : null;
  }

  // Jumps from this place, among the pathfinder's own steps.
  function add(moves, node, out) {
    if (!on() || !moves.allowSprinting || typeof bot.food === "number" && bot.food <= 6) return out;
    const get = (a, h, c) => moves.getBlock(node, a, h, c), { x, y, z } = node, below = get(0, -1, 0), feet = get(0, 0, 0);
    if (!below.physical || Math.abs(below.height - y) > 0.07 || !feet.safe || feet.liquid || CLIMB.test(feet.name || "") || CLIMB.test(below.name || "") || !get(0, 1, 0).safe) return out;
    const low = !get(0, 2, 0).safe;   // no room to jump up: only small gaps
    // In the middle of a floor there is nothing to jump over.
    let edge = false;
    for (let a = -1; a <= 1 && !edge; a++) for (let c = -1; c <= 1; c++) if ((a || c) && (!get(a, -1, c).physical || !get(a, 0, c).safe)) { edge = true; break; }
    if (!edge) return out;
    const known = new Set(out.map(n => n.hash));
    for (const { a, c, far, need } of OFFSETS) {
      const found = [];
      for (let h = 1; h >= -DOWN; h--) {
        const b = get(a, h, c), n = b.name;
        if (CLIMB.test(n || "")) { if (need <= REACH[h] && (h === 1 ? far > 1 || !CLIMB.test(get(a, 0, c).name || "") : far >= 1.9)) found.push({ h, ladder: true }); continue; }
        if (!b.safe || b.liquid || BAD.test(n || "")) { if (h < 1) break; continue; }
        const f = get(a, h - 1, c);
        if (f.physical) { if (far >= 1.9 && need <= REACH[h] && Math.abs(f.height - y - h) < 0.07 && !BAD.test(f.name || "") && get(a, h + 1, c).safe) found.push({ h }); break; }
      }
      for (const { h, ladder } of found) {
      const to = { x: x + a, y: y + h, z: z + c }, k = `${to.x},${to.y},${to.z}`; if (known.has(k) || no(node, to) || !planning() && !proven({ from: node, ...to })) continue;
      const air = !far ? "straight" : !low && room(get, a, c, h, 2) || need <= LOW_REACH && h < 1 && room(get, a, c, h, 1); if (!air) continue;
      const shut = (moves.exclusionStep.hard || moves.exclusionStep).call(moves, get(a, h, c)), cost = COST + 2 * far + (ladder ? 1 - h : 0) + shut; if (!(cost <= 100 && shut < AVOID)) continue;   // never into a keep-out zone
      const m = new Move(to.x, to.y, to.z, node.remainingBlocks, cost, [], [], true);
      m.torik = { kind: "leap", ...to, from: { x, y, z }, ladder: !!ladder, straight: air === "straight" }; out.push(m); known.add(k);
      }
    }
    return out;
  }

  // ---- trying a jump
  function start(p) { const s = new PlayerState(bot, { ...UP }); s.pos = p.clone ? p.clone() : new Vec3(p.x, p.y, p.z); if (p !== bot.entity.position) { s.vel = new Vec3(0, -0.0784, 0); s.onGround = true; s.isInWater = s.isInLava = s.isInWeb = false; s.jumpTicks = 0; s.jumpQueued = false; } return s; }
  const copy = s => { const n = Object.assign(Object.create(Object.getPrototypeOf(s)), s); n.pos = s.pos.clone(); n.vel = s.vel.clone(); n.control = { ...s.control }; return n; };
  function tick(s, k) { s.yaw = k.yaw; Object.assign(s.control, UP, k); bot.physics.simulatePlayer(s, world); }
  // 1: it is there. -1: it isn't going to be. 0: on its way.
  function there(s, t, edge = EDGE) {
    const x = Math.floor(s.pos.x), y = Math.floor(s.pos.y + 0.01), z = Math.floor(s.pos.z);
    if (s.isInLava || s.isInWater || s.isInWeb) return -1;
    if (t.ladder) return x === t.x && z === t.z && y === t.y && CLIMB.test(at(x, y, z)?.name || "") ? 1 : s.onGround || s.vel.y < 0 && s.pos.y < t.y - 0.5 ? -1 : 0;
    if (s.onGround) return Math.abs(s.pos.y - t.y) < 0.08 && Math.abs(s.pos.x - t.x - 0.5) < edge && Math.abs(s.pos.z - t.z - 0.5) < edge ? 1 : -1;
    return s.vel.y < 0 && s.pos.y < t.y - 0.3 ? -1 : 0;
  }
  // How far it still gets when the keys come up now: through the air down to the goal's height, and on the ground there.
  function slides(s, t, v) { let y = s.pos.y, vy = s.vel.y, d = 0; if (t.ladder || !(v > 0)) return 0; for (let i = 0; i < AIR_TICKS && (vy > 0 || y > t.y); i++) { y += vy; vy = (vy - 0.08) * 0.98; d += v; v *= 0.91; } return d + v * 1.2; }
  // In the air: on the way it jumped for some ticks, then to the middle of the goal, and slower in time to stop there.
  function steer(s, t, i, way) {
    const dx = t.x + 0.5 - s.pos.x, dz = t.z + 0.5 - s.pos.z, far = Math.hypot(dx, dz), speed = (s.vel.x * dx + s.vel.z * dz) / (far || 1);
    const yaw = i < way.later ? way.yaw : Math.atan2(-dx, -dz), over = i >= way.later && slides(s, t, speed) > far;
    return { yaw, forward: !over && far > 0.05, back: false, sprint: !over, jump: false };
  }
  // On a ladder: to its middle, no higher and no lower.
  function cling(s, t) { const dx = t.x + 0.5 - s.pos.x - s.vel.x * GLIDE, dz = t.z + 0.5 - s.pos.z - s.vel.z * GLIDE; return { yaw: Math.atan2(-dx, -dz), forward: Math.hypot(dx, dz) > 0.08, back: false, sprint: false, jump: s.pos.y < t.y + 0.1 }; }
  const first = way => ({ yaw: way.yaw, forward: !way.still, back: false, sprint: !way.still, jump: true });
  // From the state right before the jump: the keys up to the landing, or null.
  function flight(s0, t, way) {
    const s = copy(s0), keys = [first(way)]; stats.tries++;
    tick(s, keys[0]);
    for (let i = 0; i < AIR_TICKS; i++) {
      const how = there(s, t, FIRM); if (how < 0) return null;
      if (how > 0) {
        if (t.ladder) { for (let j = 0; j < SETTLE; j++) { tick(s, cling(s, t)); if (Math.floor(s.pos.x) !== t.x || Math.floor(s.pos.z) !== t.z || !CLIMB.test(at(t.x, Math.floor(s.pos.y), t.z)?.name || "")) return null; } return keys; }
        for (let j = 0; j < SETTLE; j++) { tick(s, { ...UP, yaw: s.yaw }); if (there(s, t, FIRM) !== 1) return null; }   // and it stays there
        return keys;
      }
      keys.push(steer(s, t, i, way)); tick(s, keys[keys.length - 1]);
    }
    return null;
  }
  // The run-up from here this way: the states tick by tick, up to the last one with floor under the bot.
  function runup(s0, yaw) {
    const s = copy(s0), all = [copy(s)], k = { yaw, forward: true, back: false, sprint: true, jump: false };
    for (let i = 0; i < RUN_TICKS; i++) { const from = s.pos.y; tick(s, k); if (!s.onGround || Math.abs(s.pos.y - from) > 0.01) break; const l = all[all.length - 1]; if (Math.hypot(s.pos.x - l.pos.x, s.pos.z - l.pos.z) < 0.004 && i > 3) break; all.push(copy(s)); }
    return all;
  }
  const deadly = f => {   // what is under the jump: a fall there has to be out of the question
    const most = Math.max(4, Math.min(20, bot.health ?? 20) - 1);
    return (x, z) => { for (let d = 1; d <= most + 3; d++) { const b = at(x, f.y - d, z); if (!b || BAD.test(b.name)) return true; if (b.shapes?.length || b.name === "water") return false; } return true; };
  };
  function overDeath(f, t) { const bad = deadly(f), n = Math.ceil(Math.hypot(t.x - f.x, t.z - f.z) * 2); for (let i = 0; i <= n; i++) if (bad(Math.floor(f.x + 0.5 + (t.x - f.x) * i / n), Math.floor(f.z + 0.5 + (t.z - f.z) * i / n))) return true; return false; }

  // How to jump from here (a state on the ground): { yaw, run, later, keys } or null. sure: also a tick earlier or later.
  function ways(s0, t, sure) {
    const dx = t.x + 0.5 - s0.pos.x, dz = t.z + 0.5 - s0.pos.z, straight = Math.hypot(dx, dz) > 0.35 ? Math.atan2(-dx, -dz) : s0.yaw;
    if (t.ladder && Math.hypot(dx, dz) < 1.6) { const way = { yaw: straight, later: 0, still: true, run: 0 }, keys = flight(s0, t, way); if (keys) return { ...way, keys }; }   // close by: straight up
    for (const turn of t.straight ? [0] : TURNS) {
      const yaw = straight + turn, run = runup(s0, yaw);
      for (const later of turn ? LATER : [0]) {
        let before = null;
        for (let i = run.length - 1; i >= Math.max(0, run.length - 4); i--) {
          const keys = flight(run[i], t, { yaw, later });
          if (keys && !sure) return { yaw, later, run: i, keys };
          if (keys && before) return { yaw, later, run: i, keys };
          before = keys;
        }
      }
    }
    return null;
  }
  // Where it can start its run: at its place, or up to two blocks further back, all on the same floor.
  function spots(f, t) {
    const dx = t.x - f.x, dz = t.z - f.z, far = Math.hypot(dx, dz), out = [{ x: f.x + 0.5, y: f.y, z: f.z + 0.5 }]; if (!far) return out;
    const straight = (ux, uz) => { for (const d of [1, 2]) { let ok = true; for (let k = 0.25; k <= d + 0.01 && ok; k += 0.25) for (const [a, c] of [[-HALF, -HALF], [-HALF, HALF], [HALF, -HALF], [HALF, HALF]]) { const x = Math.floor(f.x + 0.5 - ux * k + a * 0.95), z = Math.floor(f.z + 0.5 - uz * k + c * 0.95); if (!floorAt(x, f.y, z) || !free(x, f.y, z) || !free(x, f.y + 1, z)) { ok = false; break; } } if (!ok) return; out.push({ x: f.x + 0.5 - ux * d, y: f.y, z: f.z + 0.5 - uz * d }); } };
    straight(dx / far, dz / far);
    if (dx && dz) { if (Math.abs(dx) >= Math.abs(dz)) straight(Math.sign(dx), 0); else straight(0, Math.sign(dz)); }
    return out;
  }
  const found = new Map();   // "from>to" -> { how, until }: what was tried out for the planned route is good for the walk, too
  function solve(f, t) {
    const sure = overDeath(f, t);
    for (const spot of spots(f, t)) { const way = ways(start(new Vec3(spot.x, spot.y, spot.z)), t, sure); if (way) return { spot, sure }; }
    return null;
  }
  // It doesn't work from quite where the bot stands: a little further back or to the front it may.
  function beside(t) {
    const p = bot.entity.position, dx = t.x + 0.5 - p.x, dz = t.z + 0.5 - p.z, far = Math.hypot(dx, dz) || 1, sure = overDeath(t.from, t);
    for (const s of spots(t.from, t)) for (const d of [0.12, -0.12, 0.2, -0.2]) { const spot = { x: s.x + dx / far * d, y: s.y, z: s.z + dz / far * d }; if (cur.been?.some(b => Math.hypot(b.x - spot.x, b.z - spot.z) < 0.06)) continue; if (ways(start(new Vec3(spot.x, spot.y, spot.z)), t, sure)) { (cur.been ||= []).push(spot); return { spot, sure }; } }
    return null;
  }
  const proven = t => { const k = found.get(name(t.from, t)); return k && k.until > now() ? k.how : null; };
  // Do the jumps of this route work? Those that don't are left out of the next one. After each spot tried the others get their turn.
  async function check(path) {
    let ok = true;
    for (const { torik: t } of path) if (t?.kind === "leap" && !proven(t)) {
      stats.planned++; let how = null;
      try {
        const sure = overDeath(t.from, t);
        for (const spot of spots(t.from, t)) { if (ways(start(new Vec3(spot.x, spot.y, spot.z)), t, sure)) { how = { spot, sure }; break; } await new Promise(done => setTimeout(done, 1)); }
      } catch {}
      if (how) { if (found.size > MOST) found.clear(); found.set(name(t.from, t), { how, until: now() + PROVEN_MS }); } else { refuse(t.from, t); ok = false; }
    }
    return ok;
  }

  // ---- the jump itself. "go": it is at it. "fail": it doesn't work from here.
  let cur = null;
  let mine = false;   // these keys are ours: anybody else's jump in front of such a gap is one too early
  const press = k => { mine = true; try { if (k.yaw !== undefined) bot.look(k.yaw, 0); for (const n of Object.keys(UP)) if (bot.controlState[n] !== !!k[n]) bot.setControlState(n, !!k[n]); } finally { mine = false; } };
  const here = () => { const s = start(bot.entity.position); return s; };
  const same = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z, flying = () => !!cur && (cur.phase === "air" || cur.phase === "hold");
  function drive(t, since) {
    const e = bot.entity, p = e.position;
    if (!cur || !same(cur.t, t) || cur.since !== since && cur.phase !== "air") { cur = { t, since, tries: 0, phase: "to" }; t.how ||= proven(t) || solve(t.from, t); if (!t.how) { refuse(t.from, t); return "fail"; } }
    if (cur.phase === "to") {
      const s = t.how.spot, dx = s.x - p.x, dz = s.z - p.z, far = Math.hypot(dx, dz);
      if (!e.onGround) { press({ ...UP }); return "go"; }
      if (Math.abs(p.y - s.y) > 0.3 || far > 4) return "fail";
      if (far > 0.05) { press({ ...UP, yaw: Math.atan2(-dx, -dz), forward: Math.hypot(e.velocity.x, e.velocity.z) * 2.2 < far, sneak: far < 0.7 }); return "go"; }
      press({ ...UP }); if (Math.hypot(e.velocity.x, e.velocity.z) > 0.004) return "go";
      cur.way = ways(here(), t, t.how.sure);
      if (!cur.way) { if (++cur.tries > 3) { refuse(t.from, t); return "fail"; } const s2 = beside(t); if (!s2) { refuse(t.from, t); return "fail"; } t.how = s2; return "go"; }
      cur.phase = "run"; cur.i = 0;
    }
    if (cur.phase === "run") {
      const w = cur.way, s = here(), jump = cur.i >= w.run;
      // Run on only as long as the jump works from here.
      let ok = e.onGround, keys = null;
      if (ok && jump) { keys = flight(s, t, w); ok = !!keys; }
      else if (ok) { const run = runup(s, w.yaw); keys = run[w.run - cur.i] && flight(run[w.run - cur.i], t, w); ok = !!keys; }
      if (!ok) {
        const again = e.onGround && cur.tries < 3 ? ways(s, t, false) : null;   // rounding, or a push: from here then
        if (again) { cur.tries++; cur.way = again; cur.i = 0; return drive(t, since); }
        stats.stopped++; press({ ...UP, sneak: true }); cur.phase = "to"; if (++cur.tries > 4) { refuse(t.from, t); return "fail"; } return "go";
      }
      if (!jump) { cur.i++; press({ ...UP, yaw: w.yaw, forward: true, sprint: true }); return "go"; }
      stats.jumped++; cur.phase = "air"; cur.i = 0; press({ ...UP, ...first(w) }); return "go";
    }
    if (cur.phase === "hold") {   // on the ladder: to its middle, or it slides on past it
      const k = Math.floor(p.x) === t.x && Math.floor(p.z) === t.z, rests = (at, v, c) => Math.abs(at - c) < 0.35 && Math.abs(at + v * GLIDE - c) < 0.3;   // where it glides to without a key
      if (!k || rests(p.x, e.velocity.x, t.x + 0.5) && rests(p.z, e.velocity.z, t.z + 0.5) || cur.i++ > 20) { stats[k ? "landed" : "missed"]++; press({ ...UP, jump: k }); cur = null; return k ? "there" : "fail"; }
      press({ ...UP, ...cling(here(), t) }); return "go";
    }
    // In the air: what it does follows from where it is, as it was tried.
    const s = here(), how = cur.i ? there(s, t) : 0;
    if (how > 0 && t.ladder) { cur.phase = "hold"; cur.i = 0; press({ ...UP, ...cling(s, t) }); return "go"; }
    if (how > 0) { stats.landed++; press({ ...UP }); cur = null; return "there"; }
    if (cur.i && how < 0) { stats.missed++; cur = null; press({ ...UP }); return "fail"; }
    press({ ...UP, ...steer(s, t, cur.i, cur.way) }); cur.i++; return "go";
  }
  // The walk was broken off or led elsewhere in the middle of a jump: it is finished all the same. true: still at it.
  function finish(next) {   // next: the step the route goes on with now, if any
    if (!flying() || next && same(cur.t, next)) return false;
    drive(cur.t, cur.since); return true;
  }
  return { add, check, finish, drive, refuse, solve, ours: () => mine, busy: flying };
}
module.exports = { create, stats };
