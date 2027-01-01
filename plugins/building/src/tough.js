// Blocks nobody finds a way to. At the end of a base ten bots went for the same one over and over: each took /home and opened
// walls on the way, every opened wall was the next block to see to, and the build never ended.
// So one bot at a time has its turn at such a block and the others wait. The next one comes from another side, and after a few
// turns the block stays as it is, the page says where, and the build goes on without it.
const TURN = 45000, TURNS = 5, FEW = 40, LONG = 20 * 60000, SOON = 60000, NEAR = 1.6;
// left(): how many cells of the build are open. few: from so many on, every block has only one bot at it.
// alone(): nobody else is there to have a turn.
function createTough({ now = Date.now, left = () => 0, alone = () => false } = {}) {
  const of = new Map(), walls = new Map(), few = () => left() <= FEW;
  const has = (x, id, t) => x.by === id && t < x.until, free = (x, id, t) => t >= x.until && t >= x.rest && (x.by !== id || alone() || t >= x.until + 8000);
  function begin(l, id) {   // its turn begins, or goes on
    const t = now(); for (const i of l) { let x = of.get(i); if (!x) of.set(i, x = { n: 0, bad: 0, by: null, until: 0, rest: 0, since: t, ends: [] }); if (!has(x, id, t)) Object.assign(x, { n: x.n + 1, by: id, until: t + TURN }); }
  }
  // Only these now: what it had besides is free for others, and doesn't count as a turn when it never came to anything.
  function only(l, id) { const t = now(), s = new Set(l); for (const [i, x] of of) if (!s.has(i) && has(x, id, t)) { x.until = t; if (!x.bad) x.n--; if (x.n <= 0) of.delete(i); } }
  return {
    begin, only, few,
    may: (i, id) => { const x = of.get(i), t = now(); return !x || has(x, id, t) || free(x, id, t); },
    no: l => { for (const i of l) { const x = of.get(i); if (x) x.bad++; } },   // something went wrong, its turn goes on
    end: (l, id) => { const t = now(); for (const i of l) { const x = of.get(i); if (x && has(x, id, t)) { x.bad++; x.until = t; x.rest = t + (alone() ? 0 : 4000); } } },
    // Where it stood, or wanted to stand, when nothing came of it: the next one doesn't go there, except on the last turn.
    side: (l, p) => { for (const i of l) { const x = of.get(i); if (x && x.ends.length < 24) x.ends.push(p); } },
    sides: i => { const x = of.get(i); return x && x.n > 1 && x.n % TURNS ? x.ends : []; }, tried: (i, f) => { const x = of.get(i); return !!x && x.n > 1 && x.n % TURNS > 0 && x.ends.some(e => Math.hypot(e[0] - f[0], e[1] - f[1], e[2] - f[2]) < NEAR); },
    is: i => of.has(i), done: i => of.delete(i),
    over: i => { const x = of.get(i), t = now(); return !!x && t >= x.until && x.n >= TURNS && x.bad >= 3 && t - x.since > (few() ? SOON : LONG); },
    // A wall opened to get to a block that is itself such a hole: twice at most, or each hole takes the next one.
    walls: { deep: l => Math.max(0, ...l.map(i => walls.get(i) || 0)), opened: (i, n) => walls.set(i, n), most: 2 }
  };
}
module.exports = { createTough, TURN, TURNS, FEW };
