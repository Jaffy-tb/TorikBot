// The loading room over an Enderman grinder: how an endermite gets to its place without anybody going out there.
// Endermen run for an endermite they can see, and kill one they can reach. Tried on a real server: one or three
// blocks over the pad it is dead within seconds, five blocks over it none gets to it, and they still see it (they
// look four blocks up and down) and step into the hole on their way. So it sits there, over the middle of the hole.
// It can't walk off, because it sits in a minecart, and that stands on a powered rail without power, which holds it.
//
// A ladder leads from the corridor at the bottom through the ceiling up to a closed room, two blocks high so that no
// enderman fits in. In there is the pit, a powered rail on a redstone block with a wall at its back. A bot stands on
// it and throws ender pearls at its own feet: an endermite appears where the thrower stood. A minecart put on that
// rail leaves at once, takes the endermite along through a gap one block high and stops over the hole. The two blocks of
// rail outside have a roof, or an enderman that teleports could come to stand on them.
const { Blueprint } = require("./blueprint");
const UP = 5, HIGH = UP + 3;   // the rails over the pad, and what the whole thing takes from the pad up

// bp: the grinder as rooms.js makes it, not turned. The hole is x 8..10, z 8..10, the corridor in front of it x 8..10, z 1..7.
function add(bp, style, { pad, FL }) {
  const R = pad + UP, wall = style.wall, L = 8, C = 9, Z = 6, end = 9;
  // Ladder: on the corridor's side wall, through its ceiling, up through the pad.
  for (let y = FL + 1; y <= R + 1; y++) {
    if (y > FL + 3) for (const [x, z] of [[L - 1, Z - 1], [L + 1, Z - 1], [L, Z - 2], [L, Z]]) if (y < R || z !== Z) bp.set(x, y, z, wall);
    bp.set(L, y, Z - 1, "ladder", { facing: "east" });
    if (y > FL + 3) { bp.lateFill(L, y, Z - 2, L, y, Z - 2, 8); bp.follow([L, y, Z - 2], [L, y, Z - 1]); }   // this side stays open until the ladder hangs: nobody gets at it otherwise
  }
  bp.follow([L, pad + 1, Z - 1], [L, pad, Z - 1]);   // the pad may stand already: its hole is dug from above, before anything stands on it
  // The room: ladder, the step beside it, the pit.
  for (const x of [L, C]) { bp.set(x, R - 1, Z, x === C ? "redstone_block" : wall); bp.fill(x, R, Z, x, R + 1, Z, "air"); }
  for (let y = R; y <= R + 1; y++) for (const [x, z] of [[L - 1, Z], [C + 1, Z], [L, Z + 1], [C, Z + 1]]) if (!(x === C && z === Z + 1 && y === R)) bp.set(x, y, z, wall);
  for (const [x, z] of [[L, Z - 1], [L, Z], [C, Z]]) bp.set(x, R + 2, z, wall);
  // The line: pit, through the gap, over the hole's edge, to the middle.
  for (let z = Z + 1; z <= end; z++) { bp.set(C, R - 1, z, wall); if (z > Z + 1) bp.set(C, R + 1, z, style.slab, { type: "bottom" }); }
  for (let z = Z; z <= end; z++) bp.set(C, R, z, z === Z || z === end ? "powered_rail" : "rail", { shape: "north_south" });
  for (const [u, v, h] of HOLDS) bp.set(L + u, R + h, Z + v, wall);
  return bp;
}
// Blocks the room itself doesn't need: each gives one that hangs over nothing a side to go against, so the whole of it can be built from
// inside and no helper block has to be put up out there, and taken away again. As seen from the step: towards the pit, along the line, up.
const HOLDS = [[2, 0, -1], [0, 1, -1], [-1, 0, 2], [0, 2, 1], [0, 3, 1]];
// The rails of every loading room in a plan, wherever it is and however it is turned:
// { pit, end, way, step, foot, top, wall, area }. step: beside the pit. foot, top: the ladder. All in the plan's own numbers.
const SIDES = [[1, 0], [0, 1], [-1, 0], [0, -1]];
function lines(bp) {
  const out = [], name = (x, y, z) => bp.get(x, y, z)?.name; if (!bp) return out;
  for (const [k, a] of (bp.areas || []).entries()) if (a.kind === "endgrinder") for (let y = a.box.y1 + 1; y < bp.sy; y++) for (let z = a.box.z1; z <= a.box.z2; z++) for (let x = a.box.x1; x <= a.box.x2; x++) {
    if (name(x, y, z) !== "powered_rail" || name(x, y - 1, z) !== "redstone_block") continue;
    const way = SIDES.find(([a, c]) => name(x + a, y, z + c) === "rail"), side = SIDES.find(([a, c]) => name(x + a, y, z + c) === "air"); if (!way || !side) continue;
    let n = 1; while (/rail$/.test(name(x + way[0] * (n + 1), y, z + way[1] * (n + 1)))) n++;
    const step = { x: x + side[0], y, z: z + side[1] }, top = { x: step.x - way[0], y, z: step.z - way[1] }; if (name(top.x, y, top.z) !== "ladder") continue;
    let foot = y; while (name(top.x, foot - 1, top.z) === "ladder") foot--;
    const wall = { east: [-1, 0], west: [1, 0], south: [0, -1], north: [0, 1] }[bp.get(top.x, y, top.z).props.facing];   // what the ladder hangs on
    out.push({ area: k, pit: { x, y, z }, way, wall, end: { x: x + way[0] * n, y, z: z + way[1] * n }, step, top, foot: { ...top, y: foot } });
  }
  return out;
}
const frame = l => { const u = [l.pit.x - l.step.x, l.pit.z - l.step.z], v = l.way; return ([a, b, h]) => [l.step.x + u[0] * a + v[0] * b, l.step.y + h, l.step.z + u[1] * a + v[1] * b]; };
// A plan with a room from before those blocks were part of it gets them too.
function adopt(bp) {
  for (const l of lines(bp)) {
    const at = frame(l), w = bp.get(...at([-1, 0, 0])); if (!w || w.name === "air") continue;
    for (const c of HOLDS) { const p = at(c); if (!bp.inside(...p) || !bp.isAny(...p)) continue; bp.set(...p, w.name, w.props); if (bp.group) bp.group[bp.at(...p)] = bp.group[bp.at(l.top.x, l.top.y, l.top.z)]; bp.blockCount = undefined; }
  }
  return bp;
}
// Rooms that were added to a grinder that stands. Its shaft is closed on all sides, so from outside a bot gets at nothing of it without
// towers of helper blocks: seven bots got one block of 165 done in 17 minutes. shaft.js builds them from inside.
// -> [{ ...line, cells: [{ p: [x, y, z], from: [where to stand, best first] }] }], in the order they go in.
// from: { shaft: height of the feet } on the ladder, { front: true } on the floor before it, { at: [u, v], lean: [u, v] } in the room.
function inside(bp) {
  const out = []; for (const l of lines(bp)) {
    if (bp.group ? bp.group[bp.at(l.top.x, l.top.y, l.top.z)] !== 0 : !bp.openings?.some(([x, y, z]) => x === l.top.x && z === l.top.z && y > l.foot.y && y < l.top.y)) continue;
    const at = frame(l), R = l.step.y, cells = [], add = (p, ...from) => { if (bp.inside(...p) && !bp.isAny(...p) && !cells.some(c => c.p.join() === p.join())) cells.push({ p, from }); };
    for (let y = l.foot.y; y <= R + 1; y++) {
      const from = [{ shaft: y - 1 }, { shaft: y - 1.95 }, { shaft: y - 0.5 }, { shaft: y + 0.05 }, { shaft: y + 1 }], low = y - l.foot.y < 4 ? [{ front: true }] : [];
      for (const [u, v] of [[0, -2], [-1, -1], [1, -1], [0, 0]]) if (y > l.foot.y + 2 && !(v === 0 && y >= R)) add(at([u, v, y - R]), ...from);
      add(at([0, -1, y - R]), ...low, { shaft: y - 1.95 }, { shaft: y - 2.4 }, { shaft: y + 1 });
    }
    const S = [0, 0], P = [1, 0], put = (u, v, h, ...from) => add(at([u, v, h]), ...from.map(f => f.length === 2 && Array.isArray(f[0]) ? { at: f[0], lean: f[1] } : Array.isArray(f) ? { at: f } : f));
    put(0, 0, 0, { shaft: R - 1 }, P); put(0, 0, 1, { shaft: R }, P, S); put(1, 0, 1, S, P);
    put(-1, 0, 0, S); put(-1, 0, 1, S); put(-1, 0, 2, { shaft: R + 1 });
    put(1, 0, -1, [S, [1, 0]]); put(0, 1, -1, [S, [0, 1]], S); put(0, 1, 0, S, P); put(0, 1, 1, S, P);
    put(2, 0, -1, [P, [1, 0]]); put(2, 0, 0, P, S); put(2, 0, 1, P, S);
    let n = 1; while (bp.get(...at([1, n + 1, 0]))?.name?.endsWith("rail")) n++;
    for (let v = 1; v <= n; v++) put(1, v, -1, [[1, v - 1], [0, 1]]);
    for (let v = 2; v <= n; v++) put(0, v, 1, [1, 3], [1, v + 1], [1, v]);
    for (let v = n; v >= 0; v--) { put(1, v, 0, v ? [1, v - 1] : S, [1, v], P); }
    for (let v = n; v >= 1; v--) put(1, v, 1, [1, v - 1], P);
    put(0, 0, 2, S); put(1, 0, 2, P); put(0, -1, 2, { shaft: R }, { shaft: R - 0.5 });
    out.push({ ...l, frame: at, cells });
  }
  return out;
}
// A plan from before there were loading rooms, also one that stands already: the same plan with one over every grinder, or
// null when there is nothing to add. The new cells belong to no room, so the grinder stays in use while they are built.
function addTo(old, style) {
  const have = new Set(lines(old).map(l => l.area)), todo = [];
  for (const [k, a] of (old?.areas || []).entries()) {
    const d = old.doors?.[k], b = a.box; if (a.kind !== "endgrinder" || have.has(k) || !d || b.x2 - b.x1 !== 18 || b.z2 - b.z1 !== 18) continue;
    const turn = [[b.x1 + 9, b.z1], [b.x2, b.z1 + 9], [b.x1 + 9, b.z2], [b.x1, b.z1 + 9]].findIndex(([x, z]) => x === d.x && z === d.z); let pad = d.y; while (pad < old.sy && !/_trapdoor$/.test(old.get(b.x1 + 9, pad, b.z1 + 8)?.name)) pad++;
    if (turn >= 0 && pad < old.sy) todo.push({ b, turn, FL: d.y - 1, pad });
  }
  if (!todo.length) return null;
  const sy = Math.max(old.sy, ...todo.map(t => t.pad + HIGH + 1)), bp = Object.assign(Object.create(Blueprint.prototype), old, { sy, blockCount: undefined, cells: new Uint16Array(old.sx * sy * old.sz), openings: [...(old.openings || [])], dark: [...old.dark], late: new Map(old.late), after: new Map(old.after) });
  bp.cells.set(old.cells); if (old.group) { bp.group = new Uint8Array(bp.cells.length); bp.group.set(old.group); }   // it only grows upwards, so every cell keeps its number
  for (const { b, turn, FL, pad } of todo) {
    const part = add(new Blueprint(19, pad + HIGH - FL + 1, 19), style, { pad: pad - FL + 1, FL: 1 }).set(9, pad - FL + 1, 9, "air").rotated(turn), dy = FL - 1;
    for (let i = 0; i < part.cells.length; i++) {
      if (!part.cells[i]) continue; const p = part.xyz(i), x = p.x + b.x1, y = p.y + dy, z = p.z + b.z1, j = bp.at(x, y, z), w = part.palette[part.cells[i]], was = bp.palette[bp.cells[j]], c = bp.code(w.name, w.props); if (bp.cells[j] === c) continue;
      if (was && was.name !== "air") bp.openings.push([x, y, z]); bp.cells[j] = c; if (bp.group) bp.group[j] = 0;   // openings: the bots put that there themselves, so they may take it out
    }
    const move = i => { const p = part.xyz(i); return bp.at(p.x + b.x1, p.y + dy, p.z + b.z1); }; for (const [i, v] of part.late) bp.late.set(move(i), v); for (const [i, l] of part.after) bp.after.set(move(i), l.map(move));
    bp.dark.push({ x1: b.x1, x2: b.x2, z1: b.z1, z2: b.z2, y1: pad + 1, y2: pad + HIGH - 1 });
  }
  return bp;
}
module.exports = { add, addTo, adopt, inside, lines, UP, HIGH };
