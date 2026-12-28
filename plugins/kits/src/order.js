// The cheapest order to put a set of enchanted books onto one piece of gear (pure, no I/O).
//
// Anvil price for left + right (vanilla rules, which a test server uses for gear):
//   the right side's enchantments, each book multiplier x level (books are priced at half),
//   plus both sides' work penalties. The result's penalty is max(both) * 2 + 1.
// So every extra trip through the anvil makes later steps dearer, and books are best merged
// into a balanced tree first. With up to 10 books every way of merging them is tried
// (subsets of the books, DP), and the plan that costs the fewest XP POINTS wins: the bot farms
// each step's price and spends it right away, and a 30-level step costs far more points than
// two 15-level ones. A step over `limit` levels is never used (vanilla says "Too Expensive!"
// at 40; 0 = no limit).
//
// item: { rc } (its work penalty now). books: [{ name, level, id, rc }].
// Returns { steps: [{ left, right, cost }], levels, points, maxStep } where left/right are
// { item: bool, books: [index...] } (what is in each anvil slot), or null when no order keeps
// every step under the limit.
// Up to EXACT_MAX books every merge tree is tried; more books (the owner: no limit on enchantments
// per piece) use balanced(), which stays instant for any number.
const EXACT_MAX = 10;
function plan(item, books, opts = {}) {
  // Merging only when asked. One book at a time never falls back to merging (a test server makes
  // a different book when two custom books are combined): a plan whose biggest step is over the
  // limit comes back with overLimit, and the caller says so before spending any XP.
  if (!opts.merge) { const d = direct(item, books, { ...opts, limit: 0 }); return d && { ...d, overLimit: opts.limit > 0 && d.maxStep > opts.limit }; }
  return books.length > EXACT_MAX ? balanced(item, books, opts) : exact(item, books, opts);
}
// Every book straight onto the piece, never two books together (the owner: "lets not let it [combine
// books], lets have it just put the enchants on the sword"). The piece's penalty grows with each
// step whatever the book, so the dearest books go on first, while the penalty is lowest: that
// keeps the biggest step small and (points grow faster than levels) costs the fewest points.
// cap: the server's highest price for one step (a test server caps prices, no "Too Expensive!").
function direct(item, books, { limit = 0, cap = 0, bookMult = () => 2, points = l => l } = {}) {
  const order = books.map((b, i) => ({ i, value: bookMult(b.id) * b.level, rc: b.rc || 0 })).sort((a, b) => b.value - a.value || a.i - b.i);
  const steps = []; let rc = item.rc || 0, levels = 0, pts = 0, maxStep = 0; const on = [];
  for (const b of order) {
    const raw = b.value + rc + b.rc, cost = cap > 0 ? Math.min(raw, cap) : raw;
    if (limit > 0 && cost > limit) return null;
    steps.push({ left: { item: true, books: [...on] }, right: { item: false, books: [b.i] }, cost, raw });
    levels += cost; pts += points(cost); maxStep = Math.max(maxStep, cost);
    on.push(b.i); rc = Math.max(rc, b.rc) * 2 + 1;
  }
  return { steps, levels, points: pts, maxStep, rc };
}
function exact(item, books, { limit = 0, bookMult = () => 2, points = l => l } = {}) {
  const n = books.length;
  const value = books.map(b => bookMult(b.id) * b.level);
  const ITEM = 1 << n, FULL = (1 << n) - 1;
  const valOf = m => { let v = 0; for (let i = 0; i < n; i++) if (m & (1 << i)) v += value[i]; return v; };
  // best[mask] = Pareto list of { points, levels, rc, maxStep, how }.
  const best = new Map();
  const keep = (m, c) => {
    const list = best.get(m) || [];
    if (list.some(o => o.points <= c.points && o.rc <= c.rc && o.maxStep <= c.maxStep)) return;
    best.set(m, [...list.filter(o => !(c.points <= o.points && c.rc <= o.rc && c.maxStep <= o.maxStep)), c]);
  };
  for (let i = 0; i < n; i++) keep(1 << i, { points: 0, levels: 0, rc: books[i].rc || 0, maxStep: 0, how: null });
  keep(ITEM, { points: 0, levels: 0, rc: item.rc || 0, maxStep: 0, how: null });
  const popcount = m => { let c = 0; for (; m; m &= m - 1) c++; return c; };
  const masks = [];
  for (let m = 1; m <= (ITEM | FULL); m++) if (popcount(m) >= 2) masks.push(m);
  masks.sort((a, b) => popcount(a) - popcount(b));
  for (const m of masks) {
    // Split m into left + right. With the item in m, the item side is always the left.
    for (let sub = (m - 1) & m; sub > 0; sub = (sub - 1) & m) {
      const other = m ^ sub;
      let left, right;
      if (m & ITEM) { if (!(sub & ITEM)) continue; left = sub; right = other; }
      else { if (sub < other) continue; left = sub; right = other; }   // each pair once
      const L = best.get(left), R = best.get(right);
      if (!L || !R) continue;
      // Books only: the cheaper side goes right (only the right side's enchantments are paid for).
      if (!(m & ITEM) && valOf(left) < valOf(right)) [left, right] = [right, left];
      const v = valOf(right);
      for (const a of best.get(left)) for (const b of best.get(right)) {
        const cost = v + a.rc + b.rc;
        if (limit > 0 && cost > limit) continue;
        keep(m, { points: a.points + b.points + points(cost), levels: a.levels + b.levels + cost, rc: Math.max(a.rc, b.rc) * 2 + 1, maxStep: Math.max(a.maxStep, b.maxStep, cost), how: { left, right, a, b, cost } });
      }
    }
  }
  const target = n ? ITEM | FULL : ITEM;
  const done = (best.get(target) || []).sort((x, y) => x.points - y.points || x.maxStep - y.maxStep || x.rc - y.rc)[0];
  if (!done) return null;
  const steps = [];
  const side = m => ({ item: !!(m & ITEM), books: books.map((_, i) => i).filter(i => m & (1 << i)) });
  (function walk(node) {
    if (!node.how) return;
    walk(node.how.a); walk(node.how.b);
    steps.push({ left: side(node.how.left), right: side(node.how.right), cost: node.how.cost });
  })(done);
  return { steps, levels: done.levels, points: done.points, maxStep: done.maxStep, rc: done.rc };
}
// Many books: merge level by level like a tournament, so every book goes through the anvil at
// most ceil(log2(n + 1)) times and work penalties stay as low as they can. Each round the nodes
// are sorted by value (the piece always first, it is always the left side) and paired off
// highest with next highest; the lower-valued side goes right, since only the right side's
// enchantments are paid for. An odd node waits for the next round.
function balanced(item, books, { limit = 0, bookMult = () => 2, points = l => l } = {}) {
  let nodes = [{ item: true, books: [], value: Infinity, rc: item.rc || 0 }, ...books.map((b, i) => ({ item: false, books: [i], value: bookMult(b.id) * b.level, rc: b.rc || 0 }))];
  const steps = []; let levels = 0, pts = 0, maxStep = 0;
  while (nodes.length > 1) {
    nodes.sort((a, b) => b.value - a.value);
    const next = [];
    for (let i = 0; i + 1 < nodes.length; i += 2) {
      const left = nodes[i], right = nodes[i + 1];
      const cost = right.value + left.rc + right.rc;
      if (limit > 0 && cost > limit) return null;
      steps.push({ left: { item: left.item, books: left.books }, right: { item: false, books: right.books }, cost });
      levels += cost; pts += points(cost); maxStep = Math.max(maxStep, cost);
      next.push({ item: left.item, books: [...left.books, ...right.books], value: left.value + right.value, rc: Math.max(left.rc, right.rc) * 2 + 1 });
    }
    if (nodes.length % 2) next.push(nodes.at(-1));
    nodes = next;
  }
  return { steps, levels, points: pts, maxStep, rc: nodes[0].rc };
}
module.exports = { plan, exact, balanced, direct, EXACT_MAX };
