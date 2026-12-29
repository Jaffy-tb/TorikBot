// Buying what nobody can gather, smelt or craft from the server's shop (1.8.0; the owner, 2026-12-29:
// "sell diamond blocks to then be able to buy leather and other requested items that the gathering
// bots cant provide"). Off until it is switched on: Crafting page, Settings.
//
// The Shop plugin (TorikBotShared.shop) reads the menus, buys and sells. This file decides what may be
// bought, fetches just enough of the item to sell from storage, and keeps to the limits:
//  - never below `keep` of the item to sell in storage (boxed ones count too);
//  - at most `daily` of them a day, sold as well as spent: money already on the bot counts the same.
// A purchase is one row in crafting's own queue (rule type "buy"), so it has the queue's lease, cancel
// and restart handling. Only what is in the bot's inventory counts as bought. When it can't tell
// whether something was paid for, buying stops until someone presses Resume.
const recipes = require("./recipes");

const PURPOSE = "crafting";
const PRICE_MS = 30 * 60000;       // look at the menu again when a price is older than this
const BLOCKS_WAIT_MS = 10 * 60000; // too few items to sell: look again after this long
const ANIMAL = new Set(["leather"]);   // has a recipe, but not from anything a bot brings home
// "Some block drops it" is true for these too, but no such block stands around to be mined: it's one
// somebody made, or one in a few rare buildings. Bought when the shop is known to have them.
const NOT_FOUND = /^(string|book|cobweb|slime_block|honey_block|honeycomb_block|bone_block|dried_kelp_block|hay_block|resin_block|resin_clump|sponge|wet_sponge|dragon_egg|sniffer_egg|heavy_core|wither_rose|bell|beacon|conduit|lodestone|enchanting_table|brewing_stand|ender_chest|end_rod|sea_lantern|prismarine_crystals|.*_(head|skull|shulker_box)|shulker_box)$/;
const EPS = 1e-6;
const SAY = r => r?.why || r?.code || "";
const dayOf = t => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
const tomorrow = t => { const d = new Date(t); d.setHours(24, 1, 0, 0); return d.getTime(); };

// deps: what the crafting worker already has. baseRoute(item): "gather" | "smelt" | null.
function create({ store, shared, baseRoute, invSlots, emptySlots, keepSet, pull, unpack, dump, pace, setStage = () => {}, now = Date.now, log = () => {} }) {
  const cfg = () => store.config().buy || { enabled: false };
  const shop = () => { const s = shared().shop; return s && s.version >= 1 && ["price", "look", "balance", "buy", "sell", "spentToday"].every(f => typeof s[f] === "function") ? s : null; };
  const state = () => store.buyingState?.() || {};
  const save = s => store.setBuyingState({ ...state(), ...s });
  const price = item => { try { return shop()?.price(item) || null; } catch { return null; } };
  const soldToday = () => { const s = state(); return s.day === dayOf(now()) ? s.sold || 0 : 0; };
  const addSold = n => save({ day: dayOf(now()), sold: Math.max(0, soldToday() + n) });

  // ---- What may be bought ----
  // Why this item can't be bought right now, or null when it can.
  function whyNot(item) {
    const c = cfg();
    if (!c.enabled) return shop() ? "buying from the shop is off (Crafting page, Settings)" : "";
    if (!shop()) return "buying needs a newer Shop plugin";
    if (state().stopped) return `buying is stopped: ${state().stopped}`;
    if (item.includes(":") || item === c.sell || c.never.includes(item)) return "it's not to be bought";
    if (price(item)?.sells === false) return "the shop doesn't sell it";
    return null;
  }
  // What an item costs in shop money when bots get everything they can themselves: 0 = they can get
  // it, Infinity = no way known. Only looks at the recipes this item leads to. own: false leaves out
  // buying the item itself, so the result is what making it costs.
  function costOf(reg, item, own = true) {
    const all = recipes.recipesFor(reg), seen = new Set([item]), list = [item], cost = new Map();
    for (let i = 0; i < list.length && list.length < 400; i++) {
      const n = list[i], base = baseRoute(n);
      let c = Infinity, input = null;
      if (base === "gather" && !NOT_FOUND.test(n)) c = 0;
      else if (base === "smelt") { try { input = shared().smelting?.inputFor?.(n) || null; } catch {} if (!input) c = 0; }
      const p = c && (own || n !== item) && whyNot(n) === null ? price(n) : null;
      if (p?.sells && p.buyEach > 0) c = Math.min(c, p.buyEach);
      cost.set(n, { c, input });
      if (!c) continue;
      for (const k of [input, ...(all.get(n) || []).flatMap(g => g.uses.flatMap(u => u.names))]) if (k && !seen.has(k)) { seen.add(k); list.push(k); }
    }
    const at = k => cost.get(k)?.c ?? Infinity;
    for (let changed = true, r = 0; changed && r < 20; r++) {
      changed = false;
      for (const [n, e] of cost) {
        let c = Math.min(e.c, e.input ? at(e.input) : Infinity);
        for (const g of all.get(n) || []) c = Math.min(c, g.uses.reduce((a, u) => a + u.count * Math.min(...u.names.map(at)), 0) / g.count);
        if (c < e.c - EPS) { e.c = c; changed = true; }
      }
    }
    return at(item);
  }
  // Should a shortage of this item be bought? base: how bots could get it, from the controller.
  function wants(reg, item, base = baseRoute(item)) {
    if (!reg || whyNot(item) !== null) return false;
    if (cfg().always.includes(item)) return true;
    if (base === "gather" && !(NOT_FOUND.test(item) && price(item)?.sells)) return false;
    if (base === "smelt" && !(price(item)?.sells && stockOf(shared().smelting?.inputFor?.(item)) < 1)) return false;
    return costOf(reg, item, false) > 0;
  }
  const stockOf = n => { try { return n ? shared().storage?.stock?.(n, { plain: true }) || 0 : 0; } catch { return 0; } };
  // Buy the item itself, rather than make it from something else that has to be bought?
  function itself(reg, item, base = baseRoute(item)) {
    if (!wants(reg, item, base)) return false;
    if (ANIMAL.has(item) || cfg().always.includes(item) || !recipes.recipesFor(reg).has(item)) return true;
    const p = price(item);
    return !!p?.sells && p.buyEach <= costOf(reg, item, false) + EPS;
  }

  // ---- One purchase ----
  class Later extends Error { constructor(message, until) { super(message); this.later = until; } }
  function stop(why) { save({ stopped: why }); return new Error(`${why}. Check the bot and storage, then press Resume on the Crafting page`); }
  const held = (bot, item) => invSlots(bot).reduce((n, [, it]) => n + (it.name === item && plain(it) ? it.count : 0), 0);
  const plain = it => require("./clicks").plain(it);
  const everywhere = (bot, api, item) => { let n = 0; try { n = typeof api.totals === "function" ? api.totals(item) : 0; } catch {} return n + held(bot, item); };

  // ctx: { bot, botId, config, api, io, order, L, onMade(n), message(text) }
  async function run({ bot, botId, config, api, io, order, L, onMade, message }) {
    const s = shop(), c = cfg(), item = order.item, SELL = c.sell;
    const no = whyNot(item); if (no !== null) throw new Error(no || "buying from the shop is off");
    let made = order.made || 0, purse = 0, sales = 0, dear = 0, short = 0;
    const got = n => { if (n > 0) { made += n; onMade(n); } };
    const waitOf = () => store.waitOf(store.order(order.id)) || {};
    const pending = v => { const w = { ...waitOf() }; if (v) w.buying = v; else delete w.buying; store.update(order.id, { wait: w }); };
    const kept = keepSet(bot);
    // The shop's menu may still be open, or a purchase not settled: no chests until then.
    const quiet = async () => { for (let i = 0; i < 240 && s.busy?.(botId); i++) { await pace(bot, "wait", 500); io.check(); } if (s.busy?.(botId)) throw new Error("the shop's menu stays busy"); };
    const putAway = async () => { await quiet(); await dump(bot, config, api, io, i => kept.has(i)); };

    // A restart or lost connection in the middle of a purchase: what arrived counts. Money gone
    // without the items: don't guess.
    const was = waitOf().buying;
    if (was) {
      const came = Math.max(0, Math.min(was.n, everywhere(bot, api, item) - was.had));
      if (!came && dayOf(now()) === was.day && s.spentToday(PURPOSE) > was.spent + EPS) throw stop(`${was.n} ${L(item)} may have been paid for, but they didn't arrive`);
      pending(null); got(came);
    }
    async function look() {
      setStage("reading the shop's prices");
      const r = await s.look(botId, { items: [item, SELL], check: io.check });
      io.check();
      // This server's /shop is a place, not a menu: back to the base, and leave it.
      if (r?.code === "place") { await quiet(); try { await shared().homeDump?.run?.(botId, bot, "back from the shop", { travel: true }); } catch {} }
      if (r?.ok === false && old(item)) throw new Error(`couldn't read the shop${SAY(r) ? `: ${SAY(r)}` : ""}`);
    }
    const old = n => { const p = price(n); return !p || p.sells == null || now() - (p.at || 0) > PRICE_MS; };
    if (made < order.count && (old(item) || old(SELL))) await look();

    while (made < order.count) {
      io.check();
      if (store.config().paused) throw Object.assign(new Error("Paused before buying more"), { requeue: true });
      const p = price(item);
      if (p?.sells === false) throw new Error(`the shop doesn't sell ${L(item)}`);
      if (!(p?.buyEach > 0)) throw new Error(`couldn't read the shop's price for ${L(item)}`);
      const lim = cfg();   // changed meanwhile: the new limits count
      if (!lim.enabled) throw new Error("buying was switched off");
      const spare = () => Math.max(0, api.stock(SELL, { plain: true }) - lim.keep);
      const soldLeft = () => Math.max(0, lim.daily - soldToday());
      const full = () => new Later(`Today's limit is reached (${lim.daily} ${L(SELL)} a day). ${made ? `${made} of ${order.count} bought; the rest` : "It"} waits until tomorrow, or until you raise the limit`, tomorrow(now()));
      const few = () => new Later(`Waiting for ${L(SELL)} to sell: storage has ${api.stock(SELL, { plain: true })}, and ${lim.keep} always stay`, now() + BLOCKS_WAIT_MS);
      const each = p.buyEach, worth = price(SELL)?.sellEach > 0 ? price(SELL).sellEach : state().worth || 0;

      async function sell(n) {
        setStage(`fetching ${n} ${L(SELL)} to sell`);
        message(`Fetching ${n} ${L(SELL)} from storage to sell`);
        await quiet();
        if (held(bot, SELL) < n) {
          const take = new Map([[SELL, n - held(bot, SELL)]]);
          await unpack(api, take, { [SELL]: 0 }, order, io);
          await pull(bot, config, api, take, io);
        }
        const have = Math.min(n, held(bot, SELL));
        if (!have) throw new Error(`storage chests had no loose ${L(SELL)} to sell`);
        io.check();
        setStage(`selling ${have} ${L(SELL)}`); message(`Selling ${have} ${L(SELL)} for ${order.count - made} ${L(item)}`);
        const before = held(bot, SELL);
        addSold(have);   // counted first: a sale cut off half way still counts
        const r = await s.sell(botId, SELL, have, { purpose: PURPOSE, check: io.check });
        const gone = Math.max(0, before - held(bot, SELL));
        addSold(gone - have);
        if (!gone) throw new Error(`the shop didn't buy the ${L(SELL)}${SAY(r) ? `: ${SAY(r)}` : ""}`);
        if (r?.earned > 0) { purse += r.earned; save({ worth: r.earned / gone }); }
        log("info", `[crafting] Order #${order.id}: sold ${gone} ${SELL} for ${r?.earned ?? "an unknown amount"}`);
      }

      if (!worth) {   // no price known for what it sells: one item tells
        if (!soldLeft()) throw full();
        if (!spare()) throw few();
        if (++sales > 6) throw new Error(`couldn't find out what the shop pays for ${L(SELL)}`);
        await sell(1); continue;
      }
      const left = lim.daily * worth - s.spentToday(PURPOSE);
      const slots = Math.max(1, emptySlots(bot) - 2);
      // Some shops only sell whole lots (16 at a time): the amount is always a number of those.
      const lot = Math.max(1, Math.floor(p.lot) || 1), lots = m => Math.max(0, Math.floor(m / lot + EPS)) * lot;
      let n = Math.min(Math.ceil((order.count - made) / lot) * lot, Math.max(lot, lots(slots * recipes.stackSize(bot.registry, item))), lots(left / each));
      if (n < 1) throw full();
      const told = await s.balance(botId); io.check();
      const money = (Number.isFinite(told) ? told : purse) - short;
      if (money + EPS < n * each) {
        const need = m => Math.ceil((m * each - money) / worth - EPS);
        const can = Math.min(spare(), soldLeft(), slots * recipes.stackSize(bot.registry, SELL));
        if (need(n) > can) {
          n = Math.min(n, lots((money + can * worth) / each));
          if (n < 1) throw soldLeft() <= spare() ? full() : few();
        }
        if (money + EPS < n * each) {
          if (++sales > 6) throw new Error(`sold ${L(SELL)}, but the money for ${n} ${L(item)} isn't there`);
          await sell(Math.max(1, need(n))); continue;
        }
      }

      setStage(`buying ${n} ${L(item)}`); message(`Buying ${n} ${L(item)} from the shop`);
      const before = held(bot, item);
      pending({ n, had: everywhere(bot, api, item), spent: s.spentToday(PURPOSE), day: dayOf(now()) });
      let r;
      try { r = await s.buy(botId, item, n, { maxCost: n * each + 0.005, purpose: PURPOSE, check: io.check }); }
      catch (e) { const came = held(bot, item) - before; if (came > 0) { pending(null); got(came); } throw e; }
      // The inventory decides, not the answer. It may be a moment behind.
      let came = held(bot, item) - before;
      for (let i = 0; i < 20 && came < (r?.got || 0); i++) { await pace(bot, "wait", 250); io.check(); came = held(bot, item) - before; }
      const lost = r?.code === "unclear" || came < (r?.got || 0) || (came <= 0 && r?.spent > 0);
      if (!lost || came > 0) pending(null);
      got(came);
      if (Number.isFinite(r?.spent)) purse = Math.max(0, purse - r.spent);
      log("info", `[crafting] Order #${order.id}: bought ${came} ${item} for ${r?.spent ?? "?"}${r?.code ? ` (${r.code})` : ""}`);
      if (lost) { pending(null); throw stop(`it isn't clear whether all ${n} ${L(item)} were paid for (${Math.max(0, came)} arrived)`); }
      if (came > 0) { sales = 0; dear = 0; short = 0; message(`Bought ${made} of ${order.count} ${L(item)}; putting them away`); await putAway(); continue; }
      if (r?.code === "not-sold") throw new Error(`the shop doesn't sell ${L(item)}`);
      if (r?.code === "refused" || ++dear > 2) throw new Error(`the shop didn't sell ${L(item)}${SAY(r) ? `: ${SAY(r)}` : ""}`);
      // Many servers show the balance in whole coins, so it can look like just enough when it isn't.
      // Counting that much less makes the next round sell one more.
      if (r?.code === "no-money") short += Math.max(0, money - n * each) + 1;
      else if (["over-cost", "price-changed"].includes(r?.code)) await look();
      else if (r?.code === "full") await putAway();
    }
    await putAway();
    return made;
  }

  const view = () => { const s = state(); return { enabled: !!cfg().enabled, shop: !!shop(), stopped: s.stopped || null, soldToday: soldToday() }; };
  return { run, wants, itself, whyNot, costOf, view, resume: () => save({ stopped: null }), _soldToday: soldToday };
}

module.exports = { create, PURPOSE };
