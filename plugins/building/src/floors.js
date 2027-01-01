// A base on several floors, close around its storage room. Every floor has one tunnel from west to east with rooms on
// both sides; they share their walls, and the floor of one is the roof of the one below. The tunnels lie right above
// each other and are joined by stairs. This file only decides which room goes where; planner.js draws it.
//
// A place for a room: { f: floor, up: north of the tunnel, x: of its west wall }. The storage room stands in the middle of
// the middle floor, or of the lowest one when the base is built up from there. Each other room goes where it is cheapest: close to the rooms it belongs to (NEAR), close to the
// middle, never where it would run into another one, further out than allowed, or crowd villagers. Then every room is
// taken out once more and put where it is best now, until nothing gets better.
const PITCH = 3, HALF = 1, WALL = HALF + 1;   // a floor is a block and two free ones; the tunnel is three wide, its walls are two from its middle
// What belongs together: [a, b, how much]. The higher, the closer.
const NEAR = [
  ["storage", "furnace", 9], ["storage", "workshop", 6], ["furnace", "workshop", 3], ["storage", "brewing", 1], ["storage", "bedroom", 1],
  ["anvil", "enchanting", 7], ["anvil", "xp", 5], ["enchanting", "xp", 5], ["anvil", "storage", 4], ["enchanting", "storage", 4], ["brewing", "enchanting", 2],
  ["crops", "crops", 3], ["crops", "trading", 7], ["pumpkin", "trading", 4], ["melon", "trading", 4], ["cactus", "trading", 3], ["crops", "storage", 2], ["sugarcane", "librarians", 2],
  ["breeder", "trading", 3], ["breeder", "librarians", 3], ["librarians", "librarians", 2], ["librarians", "storage", 1], ["trading", "storage", 1], ["pen", "storage", 1]
];
const XP = /^(mobtower|endgrinder)$/, kindOf = t => XP.test(t) ? "xp" : t, FREE = /^endgrinder$/;   // FREE: may lie further out than the rest
const weights = new Map(NEAR.flatMap(([a, b, w]) => [[`${a} ${b}`, w], [`${b} ${a}`, w]])), weight = (a, b) => weights.get(`${kindOf(a)} ${kindOf(b)}`) || 0;
const VILLAGERS = /^(trading|librarians|breeder)$/;
const STAIR = 5;          // a floor up or down counts like this many blocks of walking: the stairs are rarely right there
const ALONE = 32;         // as far as an enderman teleports: a roof closer to the grinder than this catches some of them
const SAME = 200;          // a floor between two rooms that have to be on the same one (LEVEL)
const TOGETHER = 60;      // villagers are moved by hand, so their rooms belong on one floor
const LEVEL = new Set(["anvil xp", "xp anvil", "anvil enchanting", "enchanting anvil"]);   // these on one floor: gear is mended and combined right where the XP is made
const ORDER = ["storage", "furnace", "workshop", "librarians", "crops", "trading", "breeder", "xp", "anvil", "enchanting"];

// The space a plan takes, as a few boxes: layers with the same outline are one.
function boxesOf(bp) {
  const out = [];
  for (let y = 0; y < bp.sy; y++) {
    let b = null; for (let z = 0; z < bp.sz; z++) for (let x = 0; x < bp.sx; x++) if (!bp.isAny(x, y, z)) b = b ? { x1: Math.min(b.x1, x), x2: Math.max(b.x2, x), z1: Math.min(b.z1, z), z2: Math.max(b.z2, z) } : { x1: x, x2: x, z1: z, z2: z };
    if (!b) continue; const p = out.at(-1); if (p && p.y2 === y - 1 && ["x1", "x2", "z1", "z2"].every(k => p[k] === b[k])) p.y2 = y; else out.push({ ...b, y1: y, y2: y });
  }
  // Under the floor there are only a few blocks that hold water or a bed: they count with the outline of the floor.
  if (out.length > 1 && !out[0].y1 && !out[0].y2) out[0] = { ...out[1], y1: 0, y2: 0 };
  out.forEach((b, k) => { if (out[k + 1]) b.y2 = out[k + 1].y1; }); return out;   // no box is a single layer: only roofs and floors may be shared
}
// Do two boxes get in each other's way? A wall, or a roof that is a floor, can belong to both.
const over = (a1, a2, b1, b2) => Math.min(a2, b2) - Math.max(a1, b1) + 1;
const clash = (a, b) => over(a.x1, a.x2, b.x1, b.x2) > 1 && over(a.z1, a.z2, b.z1, b.z2) > 1 && over(a.y1, a.y2, b.y1, b.y2) > 1;
// More than `most` villagers in any 16 x 16 blocks? All floors count together: a chunk goes all the way up.
function crowded(spots, most) {
  if (spots.length <= most) return false;
  for (const x of new Set(spots.map(p => p[0]))) { const s = spots.filter(p => p[0] >= x && p[0] < x + 16); if (s.length > most) for (const [, z] of s) if (s.reduce((n, p) => n + (p[1] >= z && p[1] < z + 16), 0) > most) return true; }
  return false;
}

// rooms: [{ type, bp, far }] far: at least so many blocks between the tunnel and the room, and ALONE to every other one (0: right beside the tunnel). conf: { floors: at most, chunks, villagers }
// taken: boxes that are in use already, spots: villagers in them, fixed: rooms that stand ([{ type, f, up, door }]). -> a place for each room, or null when they don't all fit
function arrange(rooms, { floors, chunks, villagers, grow, site }, { taken = [], spots = [], fixed = [], range = 90, only = null } = {}) {
  const reach = chunks * 16; let mid = Math.floor((floors - 1) / 2);
  // Built up from where the bots start: the storage room is on the lowest floor, and over the void nothing hangs below it,
  // so rooms with something under their floor (water, beds) go one up.
  const store = [...rooms, ...fixed].some(r => r.type === "storage"), up1 = grow === "up" && store, hung = rooms.map(r => { if (!up1 || floors < 2 || !/^(end|sky)$/.test(site)) return false; for (let k = 0; k < r.bp.sx * r.bp.sz; k++) if (r.bp.cells[k] > 1) return true; return false; });
  const shapes = rooms.map(r => [false, true].map(up => { const bp = up ? r.bp.rotated(2) : r.bp; return { boxes: boxesOf(bp), door: bp.door.x, sx: bp.sx, sz: bp.sz, up, spots: (r.bp.villagers || []).map(([x, z]) => up ? [r.bp.sx - 1 - x, r.bp.sz - 1 - z] : [x, z]) }; }));
  function put(i, f, up, x, far = rooms[i].far) {   // the room at that place
    const s = shapes[i][up ? 1 : 0], off = WALL + (far ? far + 1 : 0), z = up ? -off - (s.sz - 1) : off, y = f * PITCH;
    return { i, f, up, far, x, z, y, door: x + s.door, get boxes() { return this.b ||= [...s.boxes.map(b => ({ x1: b.x1 + x, x2: b.x2 + x, z1: b.z1 + z, z2: b.z2 + z, y1: b.y1 + y, y2: b.y2 + y })), ...(far ? [{ x1: x + s.door - 1, x2: x + s.door + 1, y1: y + 1, y2: y + 4, z1: up ? z + s.sz - 1 : WALL, z2: up ? -WALL : z }] : [])]; }, get spots() { return this.v ||= s.spots.map(([a, b]) => [a + x, b + z]); }, cx: x + (s.sx - 1) / 2, cz: z + (s.sz - 1) / 2, x2: x + s.sx - 1, z2: z + s.sz - 1 };
  }
  const walk = (a, b) => Math.abs(a.door - b.door) + (a.up === b.up ? 0 : 3) + STAIR * Math.abs(a.f - b.f);
  // The middle of everything: the storage room, or the place where it would be. A base that stands without one goes on around its first room.
  const at = new Array(rooms.length).fill(null), core = rooms.findIndex(r => r.type === "storage"), old = fixed.find(r => r.type === "storage") || fixed[0];
  let hub = old || { door: 0, up: false, f: mid, cx: 0, cz: 0 };
  const all = [...rooms, ...fixed], W = rooms.map(r => all.map(o => weight(r.type, o.type))), level = rooms.map(r => all.map(o => LEVEL.has(`${kindOf(r.type)} ${kindOf(o.type)}`))), lives = all.map(r => VILLAGERS.test(r.type)), free = rooms.map(r => FREE.test(r.type));
  function cost(i, p, enough) {   // p: at least { f, up, far, door, cx, cz }
    let c = 0.6 * (p.far || 0) + 0.4 * Math.max(Math.abs(p.cx - hub.cx), Math.abs(p.cz - hub.cz)) + 0.5 * walk(p, hub);
    for (let k = 0; k < all.length && c < enough; k++) {
      const o = k < rooms.length ? at[k] : all[k]; if (!o || k === i) continue;
      const w = W[i][k]; if (w) c += w * walk(p, o); if (p.f !== o.f && level[i][k]) c += SAME * Math.abs(p.f - o.f); if (p.f !== o.f && lives[i] && lives[k]) c += TOGETHER * Math.abs(p.f - o.f);
    }
    return c;
  }
  const within = (i, p) => free[i] || Math.max(Math.abs(p.x - hub.cx), Math.abs(p.x2 - hub.cx), Math.abs(p.z - hub.cz), Math.abs(p.z2 - hub.cz)) <= reach;
  const near = (a, b) => over(a.x - ALONE, a.x2 + ALONE, b.x, b.x2) > 0 && over(a.z - ALONE, a.z2 + ALONE, b.z, b.z2) > 0;
  function fits(i, p) {
    if (!within(i, p)) return false; const others = at.filter((o, k) => o && k !== i);
    if (rooms[i].far && (others.some(o => near(p, o)) || taken.some(b => near(p, { x: b.x1, x2: b.x2, z: b.z1, z2: b.z2 }))) || [...others.filter(o => rooms[o.i].far), ...fixed.filter(o => o.far)].some(o => near(o, p))) return false;
    if (p.boxes.some(a => taken.some(b => clash(a, b)) || others.some(o => o.boxes.some(b => clash(a, b))))) return false;
    return !p.spots.length || !crowded([...spots, ...others.flatMap(o => o.spots), ...p.spots], villagers);
  }
  function best(i) {
    let top = Infinity, found = null; const now = at[i]; at[i] = null;
    for (let f = hung[i] ? 1 : 0; f < floors; f++) for (const up of [false, true]) for (const far of rooms[i].far ? [0, 8, 16, 24, 32, 40].map(n => n + rooms[i].far) : [0]) for (let d = 0; d <= range && 0.5 * (d - 40) < top; d++) for (const x of d ? [d, -d] : [0]) {
      const s = shapes[i][up ? 1 : 0], X = Math.round(hub.door + x - s.door), off = WALL + (far ? far + 1 : 0) + (s.sz - 1) / 2;
      const c = cost(i, { f, up, far, door: X + s.door, cx: X + (s.sx - 1) / 2, cz: up ? -off : off }, top); if (c >= top - 1e-9) continue;
      const p = put(i, f, up, X, far); if ((!only || only(p)) && fits(i, p)) { top = c; found = p; }
    }
    at[i] = now; return found && { p: found, c: top };
  }
  const total = () => at.reduce((n, p, i) => n + cost(i, p, Infinity), 0), rank = i => { const k = ORDER.indexOf(kindOf(rooms[i].type)); return k < 0 ? 99 : k; }, area = i => rooms[i].bp.sx * rooms[i].bp.sz;
  // Several orders are tried, as an early room can take the place a later one needs.
  const ids = rooms.map((_, i) => i).filter(i => i !== core), orders = [[...ids].sort((a, b) => rank(a) - rank(b) || a - b), [...ids].sort((a, b) => area(b) - area(a) || a - b), [...ids].sort((a, b) => (VILLAGERS.test(rooms[b].type) - VILLAGERS.test(rooms[a].type)) || rank(a) - rank(b) || a - b)];
  let win = null, fail = null;
  for (mid = old ? old.f : 0; mid < (old ? old.f + 1 : up1 ? 1 : Math.max(1, floors)); mid++) for (const order of old ? orders : orders.map(o => [...o])) {
    at.fill(null); hub = old || { door: 0, up: false, f: mid, cx: 0, cz: 0 };
    if (core >= 0) { const p = put(core, mid, false, -shapes[core][0].door); if (old) { order.unshift(core); } else { if (p.boxes.some(a => taken.some(b => clash(a, b)))) continue; at[core] = hub = p; } }
    let ok = true; for (const i of order) { const b = best(i); if (!b) { ok = false; fail = i; break; } at[i] = b.p; }
    if (!ok) continue;
    const settle = () => { for (let round = 0; round < 6; round++) { let better = false; for (const i of order) { const now = cost(i, at[i], Infinity), b = best(i); if (b && b.c < now - 0.01) { at[i] = b.p; better = true; } } if (!better) break; } };
    settle();
    // Rooms that belong together don't move one by one: whole floors go down where there is space, and to and fro.
    for (let again = 0; again < 4 && !old; again++) {
      const start = total(); let c = start;
      const group = (pick, df, dx) => { const was = [...at], l = order.filter(i => pick(at[i])); if (!l.length) return false; for (const i of l) { const p = at[i]; if (p.f + df < (hung[i] ? 1 : 0)) { at.splice(0, at.length, ...was); return false; } at[i] = put(i, p.f + df, p.up, p.x + dx, p.far); }
        if (total() < c - 0.01 && l.every(i => fits(i, at[i]))) { c = total(); return true; } at.splice(0, at.length, ...was); return false; };
      for (let f = 1; f < floors; f++) { while (group(p => p.f >= f, -1, 0)); for (const dx of [16, 8, 4, 2, 1, -16, -8, -4, -2, -1]) while (group(p => p.f === f, 0, dx)); }
      settle(); if (total() > start - 0.01) break;
    }
    const c = total(); if (!win || c < win.c - 0.01) win = { c, at: [...at] };
  }
  return win ? { places: win.at, cost: win.c } : { fail: fail ?? core };
}

// Stairs from floor to floor, in one of the outer lanes of the tunnel: three steps up, and a hole of three in the floor
// above. doors: [{ f, up, x }]. -> [{ f: the lower floor, x: first step, dir: 1 or -1, z: lane }]
const span = s => s.dir > 0 ? [s.x - 1, s.x + 3] : [s.x - 3, s.x + 1];
function stairs(doors, floors, { from, to, apart = 14 }) {
  const out = [];
  for (let f = 0; f < floors - 1; f++) for (let n = 0; n < 2; n++) {
    let win = null;
    for (let d = 0; d < 200 && !win; d++) for (const x of d ? [d, -d] : [0]) for (const dir of [1, -1]) for (const z of [1, -1]) {
      const s = { f, x, dir, z }, [a, b] = span(s); if (win) break;
      if (n && (a <= from || b >= to)) continue;                                  // a second one only where the tunnels are long enough anyway
      if (doors.some(o => (o.f === f || o.f === f + 1) && (o.up ? -1 : 1) === z && o.x + HALF >= a && o.x - HALF <= b)) continue;
      if (out.some(o => { const [c, e] = span(o); return Math.abs(o.f - f) <= 1 && a <= e && c <= b; }) || out.some(o => o.f === f && Math.abs(o.x - x) < apart)) continue;
      win = s;
    }
    if (win) out.push(win);
  }
  return out;
}
module.exports = { arrange, stairs, span, boxesOf, clash, crowded, PITCH, HALF, WALL, VILLAGERS };
