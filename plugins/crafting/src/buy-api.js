// What the controller (1.1.0) uses to have things bought by the crafting bot: purchases are orders
// in crafting's own queue.
const err = (status, message) => Object.assign(new Error(message), { status });

function create({ store, worker, registry, log = () => {} }) {
  // For the controller (1.1.0): wants(item, base, purpose) says whether a shortage should be bought, given how
  // else bots could get it. buy() queues a purchase for one of its requests; what already waits in a
  // Drop-Off chest isn't bought again.
  const wants = (item, base, purpose) => worker.buying.wants(registry(), item, base, purpose);
  function buy(item, count, { requester = "controller", purpose = null } = {}) {
    if (store.config().botId == null) throw err(409, "no crafting bot is set (Jobs → Crafting)");
    const why = worker.buying.whyNot(item, purpose || undefined); if (why !== null) throw err(409, why || "buying from the shop is off");
    const api = worker.storageApi(); let coming = 0;
    try { if (api?.totals && !api.basic) coming = Math.max(0, api.totals(item) - api.stock(item)); } catch {}
    const n = Math.max(0, Math.floor(count) - coming);
    const o = store.add(item, Math.max(1, n), { type: "buy" }, String(requester).slice(0, 40), purpose);
    if (!n) store.update(o.id, { status: "done", message: `Not bought: ${coming} are already in a Drop-Off chest` });
    log("info", `[crafting] ${requester} asked to buy ${count} ${item} (order #${o.id}${coming ? `; ${coming} already wait in a Drop-Off chest` : ""})`);
    return store.order(o.id);
  }
  function cancelBuy(id) {
    const o = store.order(Number(id)); if (!o) return false;
    if (o.status === "running") return worker.cancel(o.id);
    if (["queued", "waiting"].includes(o.status)) { store.update(o.id, { status: "cancelled", message: "Not needed any more" }); return true; }
    return false;
  }
  // Another order needs the same item: buy more in one go. False once the purchase has ended.
  function growBuy(id, more) {
    const o = store.order(Number(id));
    if (!o || !["queued", "waiting"].includes(o.status)) return false;
    if (more > 0) store.update(o.id, { count: o.count + more });
    return true;
  }
  const orderStatus = id => { const o = store.order(Number(id)); return o ? { id: o.id, item: o.item, count: o.count, made: o.made, status: o.status, message: o.message, resting: o.status === "waiting" } : null; };
  return { wants, whyNotBuy: (item, purpose) => worker.buying.whyNot(item, purpose), buy, cancelBuy, growBuy, orderStatus,
    purposeOf: item => worker.purpose.of({ item }) };   // for a request a person typed in
}

module.exports = { create };
