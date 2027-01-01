// The first thing of a base over the void: a floor to land on around the middle of its storage room, with a rim. One bot
// builds it out of the helper blocks it carries, and only then the others come. The real floor takes its place later on.
const R = 2;   // floor on each side of the middle; the rim goes around it
// The cells of it in the world: [{ p: [x, y, z], rim }], nearest first.
function cells(bp, o) {
  if (!bp.middle) return []; const m = bp.middle, out = [];
  for (let a = -R - 1; a <= R + 1; a++) for (let b = -R - 1; b <= R + 1; b++) {
    const far = Math.max(Math.abs(a), Math.abs(b)), p = [m.x + a + o.x, m.y - 1 + o.y, m.z + b + o.z]; out.push({ p, far, rim: false });
    if (far > R) out.push({ p: [p[0], p[1] + 1, p[2]], far: far + 1, rim: true });
  }
  return out.sort((a, b) => a.far - b.far);
}
// at(x, y, z) -> facts of a block. -> what is missing, [] once it stands or was never needed (ground, or the real floor), null when it can't be seen.
function missing(bp, o, at, begun = false) {
  const l = cells(bp, o), seen = l.map(c => at(...c.p)); if (seen.some(d => !d)) return null;
  const floor = l.filter((c, k) => !c.rim), solid = l.filter((c, k) => !c.rim && !seen[k].empty).length;
  return !begun && solid >= floor.length * 0.6 ? [] : l.filter((c, k) => seen[k].empty);
}
// Begun by the bots before a restart, and nothing of the real floor lies there yet: then it is still to be finished.
function half(project, at) {
  const l = cells(project.bp, project.origin).filter(c => !c.rim && at(...c.p)?.empty === false), own = l.filter(c => project.isTemp(...c.p));
  return own.length > 0 && !l.some(c => !project.isTemp(...c.p) && at(...c.p).name === project.wantAt(...c.p)?.name);
}
// The next ones to lay: all of the floor before any of the rim. Out over the edge is the only place from where a bot sees the
// side it builds the outer row on, and a rim above that row keeps it from leaning there (one bot opened its
// own rim and closed it again, over a hundred times).
const next = l => { const f = l.filter(c => !c.rim); return f.length ? f : l; };
// Rim that is in the way of the floor: over a gap in it, or over every block a gap could be laid from. [[x, y, z]]
function over(bp, o, at) {
  const l = cells(bp, o), full = (x, y, z) => at(x, y, z)?.empty === false, rim = new Set(l.filter(c => c.rim && full(...c.p)).map(c => c.p.join())), out = new Map(), add = p => out.set(p.join(), p);
  for (const { p: [x, y, z] } of l.filter(c => !c.rim && at(...c.p)?.empty)) {
    if (rim.has([x, y + 1, z].join())) add([x, y + 1, z]);
    const next = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([a, b]) => [x + a, y + 1, z + b]).filter(([a, b, c]) => full(a, b - 1, c)); if (next.length && next.every(p => rim.has(p.join()))) add(next[0]);
  }
  return [...out.values()];
}
// Glass that somebody put under the middle to stand on can stay as part of the floor: nothing appears on it.
function adopt(bp) {
  if (!bp.middle) return bp; bp.either ||= new Map(); const { x, y, z } = bp.middle;
  for (let a = -R - 1; a <= R + 1; a++) for (let b = -R - 1; b <= R + 1; b++) if (!bp.isAny(x + a, y - 1, z + b) && !bp.isAir(x + a, y - 1, z + b)) bp.either.set(bp.at(x + a, y - 1, z + b), "glass");
  return bp;
}
module.exports = { cells, missing, half, next, over, adopt };
