// Raw meat and fish in storage become food for the bots: when storage runs low on food that is
// ready to eat, the Smelting plugin gets an order to cook some of it. Only as much as is missing,
// because villagers buy raw meat too. Potatoes are left alone: farms plant them and villagers buy them.
const { COOKED, GOLDEN, RISKY } = require("./food");
const MOST = 128;                 // at most this many at a time
const KEY = "autoeat_cooking";    // { cooked item: id of our order }. One order per item, raised when more is wanted.

function createKitchen({ config, shared, read, write, foods, log = () => {} }) {
  let told = "";
  const say = t => { if (t !== told) { told = t; log("info", t); } };
  function check() {
    const cfg = config(), st = shared().storage, sm = shared().smelting;
    if (!cfg.cookRaw || !cfg.cookStock || typeof st?.stock !== "function" || typeof st.totals !== "function" || !sm?.order || !sm.orderStatus) return null;
    try {
      const set = foods(), mine = read(KEY) || {};
      const running = Object.values(mine).map(id => sm.orderStatus(id)).filter(o => o && o.status !== "done");
      if (running.length) return null;   // one after the other
      let ready = 0; for (const n of set) if (!COOKED[n] && !GOLDEN.has(n) && !RISKY.has(n)) ready += st.totals(n);
      if (ready >= cfg.cookStock) return null;
      const raw = Object.keys(COOKED).filter(n => n !== "potato" && set.has(COOKED[n])).map(n => ({ n, have: st.stock(n, { plain: true }) })).sort((a, b) => b.have - a.have)[0];
      if (!raw?.have) return null;
      const out = COOKED[raw.n], count = Math.min(raw.have, cfg.cookStock - ready, MOST), old = mine[out] != null ? sm.orderStatus(mine[out]) : null;
      let id = mine[out];
      if (!old || !sm.setOrderAmount?.(id, Math.max(old.loaded, old.amount) + count)) id = sm.order(out, count, { ref: "autoeat" }).id;
      write(KEY, { ...mine, [out]: id });
      say(`storage has ${ready} food ready to eat, so ${count} ${raw.n.replace(/_/g, " ")} get cooked`);
      return { item: out, count, id };
    } catch (e) { say(`couldn't order cooked food: ${e.message}`); return null; }
  }
  return { check };
}
module.exports = { createKitchen, KEY };
