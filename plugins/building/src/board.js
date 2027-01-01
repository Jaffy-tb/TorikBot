// Who of a crew fetches what. All bots of a build share it: what the build still needs, less what bots carry, what lies in
// the crew's own storage, what a bot is out for and what was brought a moment ago. So one bot goes for a thing, brings
// enough of it for everybody, puts it into that storage and looks again what helps most. Nothing is planned further ahead
// than one trip: a death, a trip that failed or a new room simply shows up in the next look.
const CHUNK = 3000, KINDS = 3, LONGEST = 25 * 60, QUICK = 5 * 60, SORTING = 4 * 60000, SETTLE = 3000;   // things per trip; seconds of work per trip; how long the storage bot may take to sort
function createBoard({ project, team, stock = () => 0, pace = () => 5, now = Date.now }) {
  const out = () => team.making ||= new Map(), come = () => team.brought ||= new Map(), free = () => team.free ||= new Map();
  // While a bot takes it out, stack by stack, it is in no chest any more and nobody has told of it yet. -> over(), once it has it.
  const taken = () => team.taken ||= new Set(), taking = (item, n) => { const x = { item, n, had: stock(item) }; taken().add(x); return () => taken().delete(x); };
  const going = item => { let n = 0; for (const x of taken()) if (x.item === item) n += Math.max(0, Math.min(x.n, x.had - stock(item))); return n; };
  const coming = item => { const l = (come().get(item) || []).filter(x => x.until > now()); l.length ? come().set(item, l) : come().delete(item); return l.length ? ((has = stock(item) + going(item)) => l.reduce((n, x) => n + Math.max(0, Math.min(x.n, x.n - (has - x.had))), 0))() : 0; };   // less what shows up there already
  const lates = [new Map(), new Map()];
  function first(plan, waits) {
    if (!plan.some(x => waits(x.item))) return plan; let n = 0; const rows = plan.map(x => { const chunk = Math.floor(n / CHUNK); n += x.count; return [chunk, waits(x.item) ? 0 : 1, x]; });
    return rows.sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(r => r[2]);   // sort keeps the order of what is equal
  }
  // What nobody has or is getting, the soonest needed first: [{ item, count }].
  // out_(bot): it is far away, so what it is out for or has with it doesn't count here.
  function open(but = null, out_ = null) {
    const late = lates[out_ ? 1 : 0];
    const need = new Map(); for (const n of project.needs(true)) need.set(n.item, (need.get(n.item) || 0) + n.count);
    const t = now(), few = Math.max(1, team.carrying.size), l = [];
    for (const [item, count] of need) { let left = count - stock(item) - coming(item) - going(item); for (const [b, m] of team.carrying) if (b === but || !out_?.(b)) left -= m.get(item) || 0; for (const [b, m] of out()) if (b !== but && !out_?.(b)) left -= m.get(item) || 0; if (left <= 0) { late.set(item, { at: null, seen: t }); continue; }
      // A block that was put down just now is neither in a bag nor known to stand yet. So one or two, and anything that was there or
      // on its way when this bot last looked, only count once they are still missing a little later.
      let x = late.get(item) || { at: t, first: true }; if (x.at === null || t - x.seen > 10000) x = { at: t }; x.seen = t; late.set(item, x); l.push((left <= few || !x.first) && t - x.at < SETTLE ? { item, count: left, fresh: true } : { item, count: left }); }
    return l;
  }
  // waits(item): work stands still at the base for want of it. So of every CHUNK of steps that comes first, or slabs for floors
  // above fill the bags while the walls wait for blocks.
  // holds(item): a few of these hold up a lot that could go on without them, so a trip for them isn't made long by anything else: five
  // buckets of water came with 385 logs.
  // One trip's worth, in the order things get built, so that what comes home can be laid. bought(item): the shop has it and nobody can
  // gather it, so it takes no trip. room: free stacks. can(item): is there a way to get it, and has it not just failed?
  function next(id, { room = 14, can = () => true, stack = () => 64, bought = () => false, waits = () => false, holds = () => false } = {}) {
    const lack = new Map(open(id).filter(x => !x.fresh && can(x.item)).map(x => [x.item, x.count])), plan = first(project.steps?.() || project.needs(true), waits), had = new Map(), got = new Map(); let left = room, time = LONGEST, kinds = 0;
    const each = n => Math.max(0.05, pace(n)), add = (n, c) => { const g = got.get(n) || 0, s = stack(n); left -= Math.ceil((g + c) / s) - Math.ceil(g / s); got.set(n, g + c); if (!bought(n)) time -= c * each(n); }, fits = n => { const s = stack(n), g = got.get(n) || 0; return left * s + Math.ceil(g / s) * s - g; };
    for (const x of plan) had.set(x.item, (had.get(x.item) || 0) + x.count);
    for (const [n, c] of had) had.set(n, Math.max(0, c - (lack.get(n) || 0)));   // what the crew has of it goes into the first steps
    for (const x of plan) {
      if (!lack.has(x.item)) continue; const h = Math.min(had.get(x.item), x.count); had.set(x.item, had.get(x.item) - h);
      const s = stack(x.item), g = got.get(x.item) || 0, most = lack.get(x.item) - g; let c = Math.min(x.count - h, most); if (c < 1) continue;
      if (bought(x.item)) { c = Math.min(most, fits(x.item)); if (c > 0) add(x.item, c); continue; }
      if (!g && kinds >= KINDS) continue; if (!g && kinds && LONGEST - time < QUICK && holds([...got.keys()][0]) && !holds(x.item)) time = Math.min(time, QUICK); const t = Math.floor(time / each(x.item));
      if (!g && kinds && t < Math.min(c, s)) continue;   // it isn't worth a start
      c = Math.min(c, fits(x.item), g || kinds ? t : Math.max(Math.min(s, c), t)); if (c < 1) continue; if (!g) kinds++; add(x.item, c);
    }
    // Whole stacks of what goes quickly, and never a trip for a few blocks of something the build needs a lot of.
    for (const [n, g] of got) { const s = stack(n), c = Math.min(Math.ceil(g / s) * s, lack.get(n)) - g; if (c > 0 && !bought(n) && (c * each(n) <= 120)) add(n, c); }
    return [...got].map(([item, count]) => ({ item, count }));
  }
  // Should this bot leave work it could do for that? Only a few at a time, and of those that could go the one with the least to place.
  function turn(id, load, size) {
    const t = now(); free().set(id, { t, load }); for (const [b, f] of free()) if (t - f.t > 60000 || out().has(b)) free().delete(b);
    if (out().size >= Math.max(1, Math.floor(size / 4))) return false;
    return ![...free()].some(([b, f]) => b !== id && (f.load < load || f.load === load && b < id));
  }
  const brought = (item, n, had = stock(item)) => { if (n > 0) come().set(item, [...(come().get(item) || []), { n, had, until: now() + SORTING }]); };
  // Taken out again, so it has arrived: from then on it counts as carried, and not twice.
  const took = (item, n) => { const l = come().get(item); if (l) for (const x of l) { const c = Math.min(x.n, n); x.n -= c; n -= c; } };
  return { open, next, turn, brought, taking, took, coming };
}
module.exports = { createBoard };
