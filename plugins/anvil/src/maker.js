// Books that another plugin's bot makes itself with this plugin's code (makeOn), and which pair of books
// is ready to combine. In the main program (index.js) and in a thread with some of the bots (from-afar.js).
const store = require("./store");
const { createRunner } = require("./runner");
const lib = require("./core-lib");

// shared: what the runner finds of other plugins (default: TorikBotShared). turn(id, name, level): asks
// for the anvil before anything is done; the reason why not, or null.
function createMaker({ ctx, s, live, info, shared, turn = null }) {
  // makeOn(bot, botId, { name, level, count, requester, config, notify, log }): that bot makes the
  // book itself with this plugin's code (the owner: kits bots "use the plugin to do the auto anvil
  // stuff" with no input from the Auto anvil's bot). config overrides the anvil settings (its own
  // anvil spot). The order is kept in the list, assigned to that bot, so the anvil bot never takes
  // it. -> { promise of the order when it ends (done | waiting | failed), stop() }.
  // record/save: the caller keeps the job ({ name, level, count, made, status, message }) in its
  // own settings; nothing goes into the Auto anvil's order list (the owner: kits does the anvil work
  // on its own). The result promise gives the record back when the run ends.
  // 1.2.13: bots running makeOn right now (id -> { name, level, by }), so other bots take turns.
  const makers = new Map();
  function makeOn(bot, id, { name, level, count = 1, config = {}, record = null, save = () => {}, notify = () => {}, log = (lv, m) => ctx.log(lv, `[${info(id)?.name || `bot ${id}`}] ${m}`) } = {}) {
    const n = store.cleanName(name);
    const o = record && (record.made || 0) < record.count ? record : { id: `job-${id}-${Date.now()}`, name: n, level: Number(level), count, made: 0, status: "queued", message: "" };
    if (o.count - (o.made || 0) < count) o.count = (o.made || 0) + count;
    save(o);
    const own = { ...o };
    const view = { ...s, config: () => ({ ...s.config(), ...config }),
      orders: () => [own], nextOrder: () => own, waitingOrders: () => [],
      updateOrder: (oid, patch) => { if (oid !== own.id) return s.updateOrder(oid, patch); Object.assign(own, patch); save({ ...own }); return own; } };
    const r = createRunner({ bot, id, store: view, goals: ctx.bot.goals, walk: lib("hands").walker(bot),
      online: () => info(id)?.state?.status === "online" && live.get(id) === bot && !!bot.entity, notify, log, ...(shared ? { shared } : {}) });
    let stopped = false;
    makers.set(id, { name: n, level: Number(level), view: () => r.view() });
    const promise = (async () => {
      try {
        const why = turn ? await turn(id, n, Number(level)) : null;
        if (stopped) throw Object.assign(new Error("Stopped"), { name: "CancelledError" });
        if (why) view.updateOrder(own.id, { status: "waiting", message: why }); else await r.runOne(own);
      }
      catch (e) {
        const back = e?.name === "CancelledError" || e?.name === "InterruptedError" || s.INTERRUPTED.test(e?.message || "");
        view.updateOrder(own.id, back ? { status: "queued", message: `interrupted (${e.message}); picks up where it left off` } : { status: "failed", message: e.message });
      }
      finally { if (makers.get(id)) makers.delete(id); }
      return { ...own };
    })();
    return { order: own, promise, stop: () => { stopped = true; r.stop(); }, view: () => r.view() };
  }
  // 1.2.13 (the owner: gathering bots "earning alot of xp ... auto switch them to combining fortune
  // books"): the cheapest pair of one enchantment's books ready to combine, from storage and the
  // enchantment's chest as last seen, and its price (the one the anvil showed before, else a guess).
  // -> { level, target, cost, known } | null.
  function combineReady(name, { max = Infinity } = {}) {
    const B = lib("trade").books, plan = require("./plan"), namer = B.enchantNamer(s.registry() || undefined), k = B.key(name);
    if (!k) return null;
    const one = item => { const l = B.storedEnchants(item, namer, [name]); return l.length === 1 && B.key(l[0].name) === k ? { level: l[0].level, rc: B.repairCost(item), id: l[0].id } : null; };
    const have = [];
    if (s.config().useChest) for (const b of s.chestSeen()[k]?.books || []) have.push({ ...b });
    if (s.config().useStorage) for (const r of s.storageBooks()) { const e = one({ ...r, name: "enchanted_book" }); if (e) for (let i = 0; i < (r.count || 1); i++) have.push(e); }
    const pair = plan.nextPair(have, max);
    if (!pair) return null;
    const [a, b] = pair, lv = a.level, learned = s.learned();
    const known = learned[plan.costKey(k, lv, a.rc || 0, b.rc || 0)];
    let cost = known;
    if (cost == null) { try { cost = plan.guessCost(a.id ?? have.find(x => x.id != null)?.id, lv, a.rc || 0, b.rc || 0, learned); } catch { cost = 30; } }
    if (!Number.isFinite(cost)) cost = 30;
    return { level: lv, target: lv + 1, cost, known: known != null };
  }
  return { makers, makeOn, combineReady };
}
module.exports = { createMaker };
