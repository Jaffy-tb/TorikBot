// Whose turn it is on the crafting bot (1.10.0). Kits, the librarian and people waited behind a
// rule's order of 1,000 diamond blocks, ten minutes each time.
//  - What people and other plugins order goes first, oldest first. Orders from standing rules come after.
//  - A rule's order is made in parts that take at most about PART_MS. Between two parts it steps aside.
//  - Rules still get done: after RULE_TURN_MS of nothing but urgent orders, a rule gets one part.
const PART_MS = 70000;
const RULE_TURN_MS = 5 * 60000;
const QUICKER = 0.8;              // a smaller part has to take at most this much of the time to be worth it
const FORGET_MS = 30 * 60000;    // how long a measured time counts (the server may have been slow just then)

const parse = o => { try { return typeof o?.rule === "string" ? JSON.parse(o.rule) : o?.rule || null; } catch { return null; } };
// A rule's own order, a purchase for a rule, or emptying the condenser: nobody is waiting for it.
function fromRule(o) {
  const r = parse(o);
  return ["all", "keep", "collect"].includes(r?.type) || !!r?.id || /^the rule for /.test(o?.requester || "");
}

function create({ store, now = Date.now }) {
  let calmAt = now();   // last time a rule had its turn, or nothing urgent was waiting
  const queued = () => store.active().filter(o => o.status === "queued").sort((a, b) => a.id - b.id);
  const urgentWaits = () => queued().find(o => !fromRule(o)) || null;
  // The order to run now. rulesMayAdd: the rules may be checked for something new to do.
  function next() {
    const all = queued(), urgent = all.find(o => !fromRule(o)), rule = all.find(fromRule);
    if (!urgent) { calmAt = now(); return { order: rule || null, rulesMayAdd: !rule }; }
    const owed = now() - calmAt >= RULE_TURN_MS;
    return { order: owed && rule || urgent, rulesMayAdd: owed && !rule };
  }
  // How big a part is, in whole grids (64 crafts of most things): a full stack goes into a grid slot with one
  // swap, 28 of them take many clicks. 1.10.0 cut parts by time alone, and small odd ones took longer than a
  // full load. Starts with all that fits; when that takes too long it tries fewer grids, and stays there only
  // if that really was quicker.
  const sizes = new Map();   // item -> { use, took: Map(grids -> { ms, at }) }
  const sizeOf = item => sizes.get(item) || sizes.set(item, { use: Infinity, took: new Map() }).get(item);
  const took = (z, grids) => { const t = z.took.get(grids); return t && now() - t.at < FORGET_MS ? t.ms : null; };
  const grids = (item, fit) => Math.min(fit, sizeOf(item).use);
  function partTook(item, n, ms) {
    const z = sizeOf(item); z.took.set(n, { ms, at: now() }); z.use = n;
    const more = [...z.took.keys()].filter(k => k > n && took(z, k) !== null).sort((a, b) => a - b)[0];
    if (more && ms > took(z, more) * QUICKER) z.use = more;   // hardly quicker than the bigger part
    else if (ms > PART_MS && n > 1) {
      const less = Math.max(1, Math.min(n - 1, Math.floor(n * PART_MS / ms))), was = took(z, less);
      if (was === null || was <= ms * QUICKER) z.use = less;
    } else if (ms <= PART_MS && !(took(z, n + 1) > PART_MS)) z.use = n + 1;
  }
  return { fromRule, next, urgentWaits, grids, partTook, ruleHadTurn: () => { calmAt = now(); } };
}

module.exports = { create, fromRule, PART_MS, RULE_TURN_MS };
