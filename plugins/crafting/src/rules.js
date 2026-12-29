// Standing crafting rules (like the smelting plugin's), checked whenever the queue is empty:
//  - "all":  craft everything storage has into an item, keeping some of the ingredient back
//            (the owner: turn all diamonds into diamond blocks except 640 diamonds).
//  - "keep": keep N of an item in the system (Storage + Drop-Off chests); craft the shortfall.
// A rule never asks the controller for missing ingredients: it crafts what storage allows.
// Each check queues ONE order (at most MAX_PER_ORDER); when it's done the rule is checked
// again, so a 45k-diamond rule runs as a chain of orders that each re-read storage.
const recipes = require("./recipes");

const MAX_PER_ORDER = 2000;
const MAX_TO_BUY = 256;   // a keep-in-stock rule has ingredients bought for at most this many at a time
const TYPES = ["all", "keep"];

// What "all" holds back: `keep` of every item the item's recipe uses directly
// (diamond block -> 640 diamonds). A recipe with a choice of items (any planks) holds back
// `keep` of each choice.
function reserveFor(reg, rule) {
  if (rule.type !== "all" || !(rule.keep > 0)) return {};
  const groups = recipes.recipesFor(reg).get(rule.output) || [];
  const out = {};
  for (const g of groups) for (const u of g.uses) for (const n of u.names) out[n] = rule.keep;
  return out;
}

// Largest amount (<= cap) storage has everything for, given the reserve held back.
function feasible(reg, item, cap, stock, opts) {
  if (cap < 1) return { count: 0, plan: null };
  const planFor = m => recipes.plan(reg, [{ name: item, count: m }], stock, opts);
  const one = planFor(1);
  if (one.missing.size) return { count: 0, plan: one };
  const full = planFor(cap);
  if (!full.missing.size) return { count: cap, plan: full };
  let lo = 1, hi = cap;   // lo works, hi doesn't
  while (hi - lo > 1) { const mid = Math.floor((lo + hi) / 2); if (!planFor(mid).missing.size) lo = mid; else hi = mid; }
  return { count: lo, plan: null };
}

// How many a rule wants right now: { count, reserve, note }.
// stock(name) = unreserved plain count in Storage chests; totals(name) = Storage + Drop-Off.
function evaluate(reg, rule, { stock, totals, max = MAX_PER_ORDER, opts = {} }) {
  const label = n => reg.itemsByName?.[n]?.displayName || n;
  if (!rule.enabled) return { count: 0, reserve: {}, note: "Off" };
  if (!recipes.recipesFor(reg).has(rule.output)) return { count: 0, reserve: {}, note: `${label(rule.output)} has no crafting recipe` };
  const reserve = reserveFor(reg, rule);
  const held = n => Math.max(0, stock(n) - (reserve[n] || 0));
  if (rule.type === "keep") {
    const have = totals(rule.output);
    const short = Math.max(0, (rule.target || 0) - have);
    if (!short) return { count: 0, reserve, note: `Has ${have} of ${rule.target}` };
    const f = feasible(reg, rule.output, Math.min(short, max), held, opts);
    if (!f.count) {
      const miss = f.plan ? recipes.describe(reg, f.plan).missing.map(m => `${m.count} ${m.label}`).join(", ") : "";
      return { count: 0, reserve, short, missing: recipes.plan(reg, [{ name: rule.output, count: Math.min(short, MAX_TO_BUY) }], held, opts).missing, note: `Has ${have} of ${rule.target}; storage is short of ${miss || "ingredients"}` };
    }
    return { count: f.count, reserve, note: `Has ${have} of ${rule.target}; crafting ${f.count}` };
  }
  // "all": as many as storage can make without going under the kept amount.
  const f = feasible(reg, rule.output, max, held);
  const kept = Object.keys(reserve).filter(n => stock(n) > 0).map(n => `${Math.min(stock(n), reserve[n])} ${label(n)}`).join(", ");
  if (!f.count) return { count: 0, reserve, note: `Nothing to craft${kept ? ` (keeping ${kept})` : ""}` };
  return { count: f.count, reserve, note: `Crafting ${f.count}${f.count >= max ? " (more after this batch)" : ""}${kept ? `, keeping ${kept}` : ""}` };
}

module.exports = { evaluate, reserveFor, feasible, TYPES, MAX_PER_ORDER, MAX_TO_BUY };
