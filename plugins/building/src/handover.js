// From bag to bag, for a base without a chest of its own: a bot that lacks something says so and stands still, one at the build
// with more than it needs comes over and throws it to it. Food goes like that too: three bots had thirty cooked pieces each
// while a fourth starved beside them.
// o: { id, bot, team, now, nap, check(), carried(n), edible() -> [{ name, foodPoints }] best first, spare(item) how many of it this bot
//   can do without, near(b) is that bot at the build, walk(goal, what, ms), goals, set, log, words, plain }
const WAIT = 40000, KEEP_FOOD = 48, MEAL = 48;   // food points: what a giver keeps for itself, and what it hands over at once
function createHandover(o) {
  const { id, bot, team } = o, wishes = () => team.wishes ||= new Map(), skip = new Map();   // skip: couldn't be reached a moment ago
  const foodOf = m => o.edible().reduce((n, f) => n + (m?.get(f.name) || 0) * f.foodPoints, 0);
  const mates = () => [...team.carrying].filter(([b]) => b !== id && o.near(b));
  const hasFood = () => mates().some(([, m]) => foodOf(m) >= KEEP_FOOD + 16);
  const hasItem = (item, least = 64) => mates().some(([, m]) => (m.get(item) || 0) >= least);
  // Says what it lacks and waits. true: it got some.
  async function ask(wish) {
    if (bot.inventory.emptySlotCount() < 1) return false; const amount = () => wish.food ? o.edible().reduce((n, f) => n + o.carried(f.name) * f.foodPoints, 0) : o.carried(wish.item);
    const had = amount(), w = { ...wish, until: o.now() + WAIT }; wishes().set(id, w); o.set("waiting", `for ${wish.food ? "some food" : o.words(wish.item)} from another bot's bag`); try { bot.clearControlStates?.(); } catch {}
    try { for (const start = o.now(); o.now() < w.until && amount() <= had;) { await o.nap(400); o.check(); if (!w.by && o.now() - start > WAIT / 2) break; } if (amount() > had) await o.nap(1500); } finally { wishes().delete(id); }
    return amount() > had;
  }
  function gift(w) {
    if (!w.food) { const n = Math.min(w.count, o.spare(w.item)); return n >= Math.min(16, w.count) && n > 0 ? [{ name: w.item, n }] : []; }
    let left = Math.min(MEAL, o.edible().reduce((n, f) => n + o.carried(f.name) * f.foodPoints, 0) - KEEP_FOOD); const out = [];
    for (const f of o.edible()) { const n = Math.min(o.carried(f.name), Math.floor(left / f.foodPoints)); if (n > 0) { out.push({ name: f.name, n }); left -= n * f.foodPoints; } } return left > MEAL - 8 ? [] : out;
  }
  // Is there somebody it could help? Asked between two blocks: laying a part can take longer than the other one waits.
  const called = () => { for (const [b, w] of wishes()) if (b !== id && !(skip.get(b) > o.now()) && w.until >= o.now() + 5000 && !w.by && o.near(b) && gift(w).length) return true; return false; };
  // Somebody here lacks what this bot has plenty of? Brings it over.
  async function serve() {
    for (const [b, w] of wishes()) {
      if (b === id || skip.get(b) > o.now() || w.until < o.now() + 5000 || w.by && w.by !== id || !o.near(b)) continue; const list = gift(w), mate = team.sites.get(b); if (!list.length || !mate?.bot?.entity) continue;
      w.by = id; w.until = o.now() + WAIT; o.set("delivering", `gives ${mate.name || "another bot"} ${list.map(x => `${x.n} ${o.words(x.name)}`).join(", ")}`);
      const at = () => mate.bot.entity?.position, close = () => at() && bot.entity.position.distanceTo(at()) < 3.6;
      try {
        if (!close()) { const p = at(); await o.walk(new o.goals.GoalNear(p.x, p.y, p.z, 2), "the other bot", 30000); } o.check(); if (!close()) throw new Error("couldn't get to it");
        let gave = 0; for (const x of list) { const i = bot.inventory.items().find(i => i.name === x.name && o.plain(i)); if (!i || !close()) continue; await bot.lookAt(at().offset(0, 0.9, 0), true); await o.nap(120); const had = o.carried(x.name); await bot.toss(i.type, null, Math.min(x.n, had)); await o.nap(300); gave += had - o.carried(x.name); }
        w.until = o.now() + 4000; if (gave) o.log("info", `gave ${mate.name || "another bot"} ${list.map(x => `${x.n} ${o.words(x.name)}`).join(", ")}`); return gave > 0;
      } catch (e) { w.by = null; o.check(); o.log("info", `couldn't hand anything to ${mate.name || "another bot"}: ${e.message}`); skip.set(b, o.now() + 30000); return false; }
    }
    return false;
  }
  return { ask, serve, called, hasFood, hasItem };
}
module.exports = { createHandover };
