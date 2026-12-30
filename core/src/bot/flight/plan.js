"use strict";
// A way through the air: from where the bot is to a place where a goal is met and it can stand.
// Works on whole blocks, in short slices so the program stays quick, one search at a time for all
// bots together. The result is pulled straight afterwards.
//   plan(ctx) -> { end: "goal" | "closer" | "none", points: [Vec3], h, edge }
// ctx: { air, from, goal, over: may it fly over the void, lands: must the end be a place to stand,
//        urgent: it hangs over the void, so no queue and longer slices,
//        rule(x, y, z): cost of a place for walking (100 = keep out), refuse(x, y, z): not here, stop() }
const { Vec3 } = require("vec3");
const SLICE_MS = 6, REST_MS = 4, MAX_NODES = 12000, MAX_MS = 800, KEEP_OUT = 40, WEIGHT = 1.6, LOW = 3;
const wait = ms => new Promise(r => setTimeout(r, ms));
const MOVES = [];
for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) for (const y of [0, 1, -1]) { if (x && z && y) continue; MOVES.push([x, y, z, Math.hypot(x, y, z)]); }
MOVES.push([0, 1, 0, 1], [0, -1, 0, 1]);

// The pathfinder hands goals its own kind of place; goals (and what wraps them) tell it by toBreak.
const place = (x, y, z) => Object.assign(new Vec3(x, y, z), { toBreak: [], toPlace: [] });
const h = (goal, p) => { try { const v = goal.heuristic(p); return Number.isFinite(v) ? v : Infinity; } catch { return Infinity; } };
const ends = (goal, p) => { try { return !!goal.isEnd(p); } catch { return false; } };

class Heap {
  constructor() { this.a = []; }
  push(n) { const a = this.a; let i = a.push(n) - 1; while (i > 0) { const p = (i - 1) >> 1; if (a[p].f <= n.f) break; a[i] = a[p]; i = p; } a[i] = n; }
  pop() { const a = this.a, top = a[0], n = a.pop(); if (a.length) { let i = 0; for (;;) { let c = 2 * i + 1; if (c >= a.length) break; if (c + 1 < a.length && a[c + 1].f < a[c].f) c++; if (a[c].f >= n.f) break; a[i] = a[c]; i = c; } a[i] = n; } return top; }
}

let line = Promise.resolve();
const stats = { plans: 0, nodes: 0, ms: 0, goal: 0, closer: 0, none: 0, across: 0 };
function plan(ctx) {
  if (ctx.urgent) return search(ctx);   // a bot over the void doesn't wait for others, nor rests as much
  const mine = line.then(() => search(ctx));
  line = mine.catch(() => {});
  return mine;
}
async function search(o) {
  const t0 = Date.now(), spot = o.lands === false ? null : target(o.goal);
  if (spot && spot.y !== null && closedOff(o, spot)) { stats.plans++; stats.none++; return { end: "none", points: [], h: Infinity, from: Infinity, edge: false, nodes: 0, ms: Date.now() - t0 }; }
  const over = spot && across(o, spot);
  if (over) {
    const r = over.edge ? null : await find({ ...o, from: over.points[over.points.length - 1] });
    if (!r || r.end === "goal") {
      stats.across++;
      const points = r ? [...over.points, ...r.points.slice(1)] : over.points;
      return { end: r ? "goal" : "closer", points, h: r ? r.h : over.h, from: over.from, edge: !r, nodes: r ? r.nodes : 0, ms: Date.now() - t0 };
    }
    if (o.stop?.()) return r;
  }
  return find(o);
}
// Goals with a place of their own say where it is.
const num = v => typeof v === "number" && Number.isFinite(v);
const target = g => g && num(g.x) && num(g.z) ? { x: Math.floor(g.x), y: num(g.y) ? Math.floor(g.y) : null, z: Math.floor(g.z) } : null;
// Is the goal in rock, or in a room that is shut on all sides? A look round it says so quickly.
const ROOM = 500;
function closedOff({ air, from, goal, refuse }, t) {
  air.fresh(); if (air.kind(t.x, t.y, t.z) === 6) return false;
  const free = (x, y, z) => { const a = air.kind(x, y, z); return a === 6 ? null : a === 0 && air.kind(x, y + 1, z) === 0; };
  const at = [Math.floor(from.x), Math.floor(from.y + 1e-3), Math.floor(from.z)], R = Math.min(6, Math.ceil(Math.sqrt(goal.rangeSq || 0)) + 2 || 3), seen = new Set(), list = [];
  for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) for (let z = -R; z <= R; z++) {
    const X = t.x + x, Y = t.y + y, Z = t.z + z;
    if (free(X, Y, Z) && air.landable(X, Y, Z) && !refuse?.(X, Y, Z) && ends(goal, place(X, Y, Z))) { seen.add(`${X},${Y},${Z}`); list.push([X, Y, Z]); }
  }
  for (let i = 0; i < list.length; i++) {
    const [x, y, z] = list[i]; if (x === at[0] && y === at[1] && z === at[2]) return false;
    for (const [a, b, c] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      const n = [x + a, y + b, z + c], k = n.join(); if (seen.has(k)) continue;
      const f = free(...n); if (f === null) return false;
      if (f) { seen.add(k); list.push(n); if (list.length > ROOM) return false; }
    }
  }
  return true;
}
// Up from where it is, straight across at the lowest height with nothing in the way, to above the goal
// or to where the loaded world ends.
function across({ air, from, goal, over = false, rule = null }, t) {
  const x = Math.floor(from.x), y = Math.floor(from.y + 1e-3), z = Math.floor(from.z), far = Math.hypot(t.x - x, t.z - z), start = h(goal, place(x, y, z));
  if (far < 12 || start === Infinity) return null;
  air.fresh();
  const cx = x + 0.5, cz = z + 0.5, ok = new Map();
  const allowed = (a, b, c) => {   // over firm ground, and not over a zone
    const k = `${a},${c}`; if (ok.has(k)) return ok.get(k);
    const u = air.under(new Vec3(a + 0.5, b, c + 0.5)); let v = over || (u.kind !== "void" && u.kind !== "unloaded");
    if (v && rule && u.y > -Infinity && rule(a, Math.ceil(u.y), c) >= KEEP_OUT) v = false;
    ok.set(k, v); return v;
  };
  const goalY = t.y ?? y, high = air.kind(x, y - 1, z) === 0 && y > goalY + 2;   // up in the air already
  for (let up = high ? y : Math.max(y, goalY) + 2, top = Math.min(up + 90, air.top() + 2); up <= top; up += up - Math.max(y, goalY) < 16 ? 2 : 5) {
    const above = new Vec3(cx, up, cz); if (!air.open(new Vec3(cx, y, cz), above)) return null;
    let end = above, edge = false, free = true;
    const n = Math.ceil(far), step = new Vec3((t.x - x) / n, 0, (t.z - z) / n);
    for (let i = 1; i <= n; i++) {
      const p = above.plus(step.scaled(i)), a = Math.floor(p.x), c = Math.floor(p.z);
      if (air.kind(a + Math.sign(step.x) * 2, up, c + Math.sign(step.z) * 2) === 6 || air.kind(a, up, c) === 6) { edge = true; break; }
      if (!allowed(a, up, c)) return null;
      if (air.kind(a, up - 1, c) !== 0 || !air.open(end, p)) { free = false; break; }
      end = p;
    }
    if (!free) continue;
    if (edge && end.distanceTo(above) < 16) return null;
    return { points: [new Vec3(cx, y, cz), above, end], edge, from: start, h: h(goal, place(Math.floor(end.x), up, Math.floor(end.z))) };
  }
  return null;
}
async function find({ air, from, goal, over = false, lands = true, rule = null, refuse = null, stop = () => false, urgent = false }) {
  const t0 = Date.now(), none = { end: "none", points: [], h: Infinity, edge: false };
  const sx = Math.floor(from.x), sy = Math.floor(from.y + 1e-3), sz = Math.floor(from.z);
  air.fresh();
  const body = new Map(), ground = new Map(), rules = new Map();
  const id = (x, y, z) => ((x - sx + 2048) * 4096 + (z - sz + 2048)) * 1024 + (y - air.bottom() + 128);
  function groundUnder(x, y, z) {   // null: nothing down there; undefined: not loaded
    const seen = []; let g;
    for (let yy = y; ; yy--) {
      const k = id(x, yy, z);
      if (ground.has(k)) { g = ground.get(k); break; }
      seen.push(k);
      if (yy <= air.bottom()) { g = null; break; }
      const b = air.kind(x, yy - 1, z);
      if (b === 6) { g = undefined; break; }
      if (b !== 0) { g = yy; break; }
    }
    for (const k of seen) ground.set(k, g);
    return g;
  }
  const costOf = (x, y, z) => { if (!rule) return 0; const k = id(x, y, z); let c = rules.get(k); if (c === undefined) { c = rule(x, y, z); rules.set(k, c); } return c; };
  let edge = false;
  function room(x, y, z) {
    const k = id(x, y, z); let ok = body.get(k);
    if (ok !== undefined) return ok;
    const a = air.kind(x, y, z); if (a === 6) edge = true;
    ok = a === 0 && air.kind(x, y + 1, z) === 0 && y <= air.top() + 1 && y >= air.bottom();
    if (ok) {
      // Zones keep bots off a piece of ground, so not over it either.
      const g = groundUnder(x, y, z);
      if (g === null || g === undefined) ok = over; else if (costOf(x, g, z) >= KEEP_OUT) ok = false;
      if (ok && costOf(x, y, z) >= KEEP_OUT) ok = false;
    }
    body.set(k, ok); return ok;
  }
  // Right over a floor: only to take off and land, or where there is no higher room.
  const low = (x, y, z) => air.kind(x, y - 1, z) !== 0;
  const stand = n => (!lands || air.landable(n.x, n.y, n.z)) && !(refuse && refuse(n.x, n.y, n.z)) && !(lands && costOf(n.x, n.y, n.z) >= KEEP_OUT);
  const heap = new Heap(), best = new Map();
  const start = { x: sx, y: sy, z: sz, g: 0, prev: null, edge: false }; start.h = h(goal, place(sx, sy, sz)); start.f = start.h * WEIGHT;
  if (start.h === Infinity) return none;
  heap.push(start); best.set(id(sx, sy, sz), 0);
  let nearest = start, found = null, nodes = 0, slice = Date.now(), busy = 0;
  while (heap.a.length && !found) {
    const n = heap.pop();
    if (n.g > best.get(id(n.x, n.y, n.z))) continue;
    if (++nodes > MAX_NODES || busy > MAX_MS) break;
    if ((nodes & 31) === 0 && Date.now() - slice > (urgent ? 3 * SLICE_MS : SLICE_MS)) { busy += Date.now() - slice; await wait(urgent ? 0 : REST_MS); if (stop()) return none; air.fresh(); slice = Date.now(); }
    if (n.h < nearest.h) nearest = n;
    if (stand(n) && ends(goal, place(n.x, n.y, n.z))) { found = n; break; }
    for (const [dx, dy, dz, d] of MOVES) {
      const x = n.x + dx, y = n.y + dy, z = n.z + dz;
      if (Math.abs(x - sx) > 2000 || Math.abs(z - sz) > 2000) continue;
      edge = false;
      if (!room(x, y, z)) { if (edge) n.edge = true; continue; }
      if (dx && dz) { if (!room(n.x + dx, n.y, n.z) || !room(n.x, n.y, n.z + dz)) continue; }
      else if (dy && (dx || dz)) { if (!room(n.x, y, n.z) || !room(x, n.y, z)) continue; }
      const g = n.g + d * (low(x, y, z) ? LOW : 1), k = id(x, y, z), had = best.get(k);
      if (had !== undefined && had <= g) continue;
      best.set(k, g);
      const m = { x, y, z, g, prev: n, h: h(goal, place(x, y, z)), edge: false }; m.f = g + m.h * WEIGHT;
      heap.push(m);
    }
  }
  busy += Date.now() - slice; stats.plans++; stats.nodes += nodes; stats.ms += busy;
  const last = found || nearest, end = found ? "goal" : last !== start ? "closer" : "none"; stats[end]++;
  const cells = []; for (let n = last; n; n = n.prev) cells.push(new Vec3(n.x + 0.5, n.y, n.z + 0.5)); cells.reverse();
  return { end, points: straighten(cells, air, (x, y, z) => (over || room(x, y, z)) && !low(x, y, z)), h: last.h, from: start.h, edge: last.edge, nodes, ms: Date.now() - t0 };
}
// Leaves out every point between two that see each other. ok: a check for each block on the way, so a
// short cut never leads over the void, over a zone or along the floor where the search went around.
function straighten(cells, air, ok) {
  if (cells.length < 3) return cells;
  const sees = (a, b) => {
    if (!air.open(a, b)) return false;
    if (!ok) return true;
    const d = b.minus(a), n = Math.ceil(d.norm());
    for (let i = 1; i < n; i++) { const p = a.plus(d.scaled(i / n)); if (!ok(Math.floor(p.x), Math.floor(p.y + 1e-6), Math.floor(p.z))) return false; }
    return true;
  };
  const out = [cells[0]]; let i = 0;
  while (i < cells.length - 1) {
    let step = 1; while (i + step * 2 < cells.length && sees(cells[i], cells[i + step * 2])) step *= 2;
    let hi = Math.min(cells.length - 1, i + step * 2 - 1), lo = i + step;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (sees(cells[i], cells[mid])) lo = mid; else hi = mid - 1; }
    out.push(cells[lo]); i = lo;
  }
  return out;
}
module.exports = { plan, straighten, place, heuristic: h, isEnd: ends, stats };
