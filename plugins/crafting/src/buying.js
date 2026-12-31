// Buying what nobody can gather, smelt or craft from the server's shop (1.8.0; the owner, 2026-12-29:
// "sell diamond blocks to then be able to buy leather and other requested items that the gathering
// bots cant provide"). Off until it is switched on: Crafting page, Settings.
//
// The Shop plugin (TorikBotShared.shop) reads the menus, buys and sells. This file decides what may be
// bought, fetches just enough of the item to sell from storage, and keeps to the limits:
//  - never below `keep` of the item to sell in storage (boxed ones count too);
//  - at most `daily` of them a day, sold as well as spent: money already on the bot counts the same.
//    That is checked before every purchase for the worst it could cost: a click may bring a full stack
//    where the menu shows the price of one (1.8.2; it did, on the first real shop).
// A purchase is one row in crafting's own queue (rule type "buy"), so it has the queue's lease, cancel
// and restart handling. Only what is in the bot's inventory counts as bought. When it can't tell
// whether something was paid for, or gets more or pays more than it asked for, buying stops until someone
// presses Resume.
const recipes = require("./recipes");
const purposes = require("./purpose");

const PURPOSE = "crafting";
const PRICE_MS = 30 * 60000;       // look at the menu again when a price is older than this
const BLOCKS_WAIT_MS = 10 * 60000; // too few items to sell: look again after this long
const ANIMAL = new Set(["leather"]);   // has a recipe, but not from anything a bot brings home
// "Some block drops it" is true for these too, but no such block stands around to be mined: it's one
// somebody made, or one in a few rare buildings. Bought when the shop is known to have them.
const NOT_FOUND = /^(string|book|cobweb|slime_block|honey_block|honeycomb_block|bone_block|dried_kelp_block|hay_block|resin_block|resin_clump|sponge|wet_sponge|dragon_egg|sniffer_egg|heavy_core|wither_rose|bell|beacon|conduit|lodestone|enchanting_table|brewing_stand|ender_chest|end_rod|sea_lantern|prismarine_crystals|.*_(head|skull|shulker_box)|shulker_box)$/;
const EPS = 1e-6;
const ODD = 1.25, COINS = 2;       // dearer than expected by more than this is a surprise; whole coins round
// Some shops raise a price while somebody buys (live, 2026-12-30: the last piece was refused as too
// dear, and that failed the whole order it was for). Each try may cost that much more than the last known price, and an order
// ends when the price is RISEN times what it was at the start. The daily limit holds all the same.
const RISE = 0.25, RISEN = 1.5;
const cash = n => (Math.round(n * 100) / 100).toLocaleString("en-US");
const SAY = r => r?.why || r?.code || "";
const dayOf = t => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
const tomorrow = t => { const d = new Date(t); d.setHours(24, 1, 0, 0); return d.getTime(); };

// deps: what the crafting worker already has. baseRoute(item): "gather" | "smelt" | null.
function create({ store, shared, baseRoute, purpose = purposes.create({ store, shared }), invSlots, emptySlots, keepSet, pull, unpack, dump, pace, setStage = () => {}, now = Date.now, log = () => {} }) {
  const cfg = () => store.config().buy || { enabled: false };
  const shop = () => { const s = shared().shop; return s && s.version >= 1 && ["price", "look", "balance", "buy", "sell", "spentToday"].every(f => typeof s[f] === "function") ? s : null; };
  const state = () => store.buyingState?.() || {};
  const save = s => store.setBuyingState({ ...state(), ...s });
  const price = item => { try { return shop()?.price(item) || null; } catch { return null; } };
  const soldToday = () => { const s = state(); return s.day === dayOf(now()) ? s.sold || 0 : 0; };
  const addSold = n => save({ day: dayOf(now()), sold: Math.max(0, soldToday() + n), spent: ownSpent() });
  // Money spent today: what this file saw leave the bot, or what the Shop plugin noted if that's more.
  const ownSpent = () => { const s = state(); return s.day === dayOf(now()) ? s.spent || 0 : 0; };
  const spentToday = () => { let n = 0; try { n = shop()?.spentToday(PURPOSE) || 0; } catch {} return Math.max(ownSpent(), n); };
  const addSpent = n => save({ day: dayOf(now()), sold: soldToday(), spent: ownSpent() + n });

  // The Shop plugin (1.0.6) stops buying for a bot by itself after a surprise, until allowed again there.
  const shopStopped = () => { try { return shop()?.stopped?.(store.config().botId) || null; } catch { return null; } };

  // ---- What may be bought ----
  // Why this item can't be bought right now, or null when it can. what: what it's for (purpose.js).
  function whyNot(item, what) {
    const c = cfg(), trade = purpose.whyNot(item, what);
    if (trade) return trade;
    if (!c.enabled) return shop() ? "buying from the shop is off (Crafting page, Settings)" : "";
    if (!shop()) return "buying needs a newer Shop plugin";
    if (state().stopped) return `buying is stopped: ${state().stopped}`;
    if (shopStopped()) return `buying is stopped on the Shop page: ${shopStopped()}`;
    if (item.includes(":") || item === c.sell || c.never.includes(item)) return "it's not to be bought";
    if (price(item)?.sells === false) return "the shop doesn't sell it";
    return null;
  }
  // What an item costs in shop money when bots get everything they can themselves: 0 = they can get
  // it, Infinity = no way known. Only looks at the recipes this item leads to. own: false leaves out
  // buying the item itself, so the result is what making it costs.
  function costOf(reg, item, own = true, what = item) {
    const all = recipes.recipesFor(reg), seen = new Set([item]), list = [item], cost = new Map();
    for (let i = 0; i < list.length && list.length < 400; i++) {
      const n = list[i], base = baseRoute(n);
      let c = Infinity, input = null;
      if (base === "gather" && !NOT_FOUND.test(n) && !(purpose.mayBuy(n, what) && price(n)?.sells)) c = 0;
      else if (base === "smelt") { try { input = shared().smelting?.inputFor?.(n) || null; } catch {} if (!input) c = 0; }
      const p = c && (own || n !== item) && whyNot(n, what) === null ? price(n) : null;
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
  function wants(reg, item, base = baseRoute(item), what = undefined) {
    if (!reg || whyNot(item, what) !== null) return false;
    if (cfg().always.includes(item) || (purpose.mayBuy(item, what) && price(item)?.sells)) return true;
    if (base === "gather" && !(NOT_FOUND.test(item) && price(item)?.sells)) return false;
    if (base === "smelt" && !(price(item)?.sells && stockOf(shared().smelting?.inputFor?.(item)) < 1)) return false;
    return costOf(reg, item, false, what || item) > 0;
  }
  const stockOf = n => { try { return n ? shared().storage?.stock?.(n, { plain: true }) || 0 : 0; } catch { return 0; } };
  // Buy the item itself, rather than make it from something else that has to be bought?
  function itself(reg, item, base = baseRoute(item), what = undefined) {
    if (!wants(reg, item, base, what)) return false;
    if (!recipes.recipesFor(reg).has(item)) return true;
    const p = price(item), made = costOf(reg, item, false, what || item);
    if (!made) return true;   // bots could get it, but it's on the list of what to buy all the same
    // Leather can be made from rabbit hide, which may cost far less. Without a price for that, it's leather.
    if (made === Infinity && (ANIMAL.has(item) || cfg().always.includes(item))) return true;
    return !!p?.sells && p.buyEach <= made + EPS;
  }

  // Making it from bought parts beats buying it (leather from rabbit hide).
  const rather = (reg, item, what) => { try { return !!reg && recipes.recipesFor(reg).has(item) && wants(reg, item, undefined, what) && !itself(reg, item, undefined, what); } catch { return false; } };

  // ---- One purchase ----
  class Later extends Error { constructor(message, until) { super(message); this.later = until; } }
  function stop(why) { save({ stopped: why }); log("warn", `[crafting] Buying stopped: ${why}`); return new Error(`${why}. Buying is stopped: check the bot and storage, then press Resume on the Crafting page`); }
  const held = (bot, item) => invSlots(bot).reduce((n, [, it]) => n + (it.name === item && plain(it) ? it.count : 0), 0);
  const plain = it => require("./clicks").plain(it);
  const everywhere = (bot, api, item) => { let n = 0; try { n = typeof api.totals === "function" ? api.totals(item) : 0; } catch {} return n + held(bot, item); };

  // ctx: { bot, botId, config, api, io, order, L, onMade(n), message(text) }
  // Resolves { made, spent, sold }: made may be more than ordered (whole lots, or a surprise).
  async function run({ bot, botId, config, api, io, order, L, onMade, message }) {
    const s = shop(), c = cfg(), item = order.item, SELL = c.sell;
    const no = whyNot(item, purpose.of(order)); if (no !== null) throw new Error(no || "buying from the shop is off");
    let made = order.made || 0, purse = 0, sales = 0, dear = 0, short = 0;
    const got = n => { if (n > 0) { made += n; purpose.hold(item, n); onMade(n); } };
    const waitOf = () => store.waitOf(store.order(order.id)) || {};
    const pending = v => { const w = { ...waitOf() }; if (v) w.buying = v; else delete w.buying; store.update(order.id, { wait: w }); };
    const bill = { spent: 0, sold: 0, ...waitOf().bill }, billed = (k, n) => { bill[k] += n; store.update(order.id, { wait: { ...waitOf(), bill } }); };
    const charge = n => { if (n > 0) { addSpent(n); billed("spent", n); } };
    const balance = async () => { const b = await s.balance(botId); io.check(); return Number.isFinite(b) ? b : null; };
    // More came, or more was paid, than asked for: what's there counts, and nothing more is bought.
    const surprise = (n, each, came, spent, top = 0) => came > n || spent > n * Math.max(each * ODD, top) + COINS ? `${n} ${L(item)} for ${cash(n * each)} were asked for, but ${came} came for ${cash(spent)}` : null;
    const kept = keepSet(bot);
    // The shop's menu may still be open, or a purchase not settled: no chests until then.
    const quiet = async () => { for (let i = 0; i < 240 && s.busy?.(botId); i++) { await pace(bot, "wait", 500); io.check(); } if (s.busy?.(botId)) throw new Error("the shop's menu stays busy"); };
    const putAway = async () => { await quiet(); await dump(bot, config, api, io, i => kept.has(i)); };

    // A restart or lost connection in the middle of a purchase: what arrived counts. Money gone
    // without the items: don't guess.
    const was = waitOf().buying;
    if (was) {
      const b = was.money == null ? null : await balance(), gone = b === null ? null : was.money - b, each = was.each || 0;
      const came = Math.max(0, Math.min(Math.max(was.n, gone > 0 && each ? Math.round(gone / each) : 0), everywhere(bot, api, item) - was.had));
      const noted = dayOf(now()) === was.day ? s.spentToday(PURPOSE) - was.spent : 0, paid = gone > COINS ? gone : Math.max(noted, came * each);
      charge(paid); pending(null); got(came);
      if (!came && paid > EPS) throw stop(`${was.n} ${L(item)} may have been paid for, but they didn't arrive`);
      const odd = each ? surprise(was.n, each, came, paid, was.top) : null; if (odd) { const e = stop(odd); if (made < order.count) throw e; }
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

    // While Combat has the bot nothing is bought: it goes on when the bot is let go.
    const free = async () => { while (bot.torikHold) { io.check(); await pace(bot, "wait", 250); } };
    let taken = 0;
    let first = 0;       // what one cost when this began
    // A stack at a time, as the money allowed for many pieces would also buy a few at a far higher price.
    // More at once while the price stays the same; then no rise is allowed for either.
    const stack = recipes.stackSize(bot.registry, item); let chunk = stack;
    let tried = false;   // a purchase brought what was asked for, in this run
    while (made < order.count) {
      await free(); io.check();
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
      const each = p.buyEach; first ||= each;
      if (each > first * RISEN + EPS) throw new Error(`${L(item)} went up from ${cash(first)} to ${cash(each)} each while buying`);
      const top = Math.max(each, Math.min(each * (1 + RISE * (dear + 1)), first * RISEN));   // the most one may cost now
      const worth = price(SELL)?.sellEach > 0 ? price(SELL).sellEach : state().worth || 0;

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
        addSold(gone - have); billed("sold", gone);
        if (!gone) throw new Error(`the shop didn't buy the ${L(SELL)}${SAY(r) ? `: ${SAY(r)}` : ""}`);
        if (r?.earned > 0) { purse += r.earned; save({ worth: r.earned / gone }); }
        log("info", `[crafting] Order #${order.id}: sold ${gone} ${SELL} for ${r?.earned ?? "an unknown amount"}`);
        if (gone > have) throw stop(`${have} ${L(SELL)} were to be sold, but ${gone} went`);
        if (worth && r?.earned > 0 && r.earned + COINS < gone * worth / 2) throw stop(`${gone} ${L(SELL)} brought only ${cash(r.earned)}, not about ${cash(gone * worth)}`);
      }

      if (!worth) {   // no price known for what it sells: one item tells
        if (!soldLeft()) throw full();
        if (!spare()) throw few();
        if (++sales > 6) throw new Error(`couldn't find out what the shop pays for ${L(SELL)}`);
        await sell(1); continue;
      }
      const allowed = lim.daily * worth, left = allowed - spentToday();
      const slots = Math.max(1, emptySlots(bot) - 2);
      // Some shops only sell whole lots (16 at a time): the amount is always a number of those.
      const lot = Math.max(1, Math.floor(p.lot) || 1), lots = m => Math.max(0, Math.floor(m / lot + EPS)) * lot;
      let n = Math.min(Math.ceil((order.count - made) / lot) * lot, Math.max(lot, lots(slots * recipes.stackSize(bot.registry, item))), lots(left / each));
      const low = (m, cost, why) => new Later(`${lim.daily} ${L(SELL)} a day is too low a limit for this: ${why}, for up to ${cash(cost)}. ${cost <= allowed + EPS ? `Only ${cash(Math.max(0, left))} of today's ${cash(allowed)} is left, so it waits until tomorrow, or until you raise the limit` : `They are worth ${cash(allowed)}. Set the limit to at least ${Math.ceil(cost / worth - EPS)}`}`, tomorrow(now()));
      n = Math.min(n, Math.max(lot, lots(chunk)));
      if (n < 1) throw lot * each > allowed + EPS ? low(lot, lot * each, `the shop sells ${lot} ${L(item)} at once`) : full();
      // The first one shows what a click really does, so it's the least there is.
      // Not needed when the Shop plugin has bought it before and knows what a click brings (1.0.6).
      if (!tried && !(Number.isFinite(p.most) && p.proven?.buy)) n = lot;
      const told = await balance(), had = told ?? purse, money = had - short;
      // What this click could cost at worst. Until one has shown otherwise, or the menu named the amount,
      // that's a full stack; never more than the money there is (with what is sold for it).
      const most = Math.max(n, Number.isFinite(p.most) ? p.most : tried ? n : recipes.stackSize(bot.registry, item));
      const purseThen = told === null ? Infinity : Math.max(had, had + Math.ceil((n * each - money) / worth - EPS) * worth), worst = Math.min(most * each, purseThen);
      if (worst > left + EPS && most > n) throw low(most, worst, `one click may buy ${most} ${L(item)}`);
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
      pending({ n, each, top, had: everywhere(bot, api, item), money: told, spent: s.spentToday(PURPOSE), day: dayOf(now()) });
      let r;
      // mostCost: what the worst case may cost (Shop 1.0.6). The bot can't lose more than it has.
      try { r = await s.buy(botId, item, n, { maxCost: (n > Math.max(stack, lot) ? n * each : Math.max(n * each, Math.min(n * top, left))) + 0.005, mostCost: told !== null && told <= left ? Math.max(left, most * each + 0.005) : left, purpose: PURPOSE, check: io.check }); }
      catch (e) {
        const came = held(bot, item) - before;
        if (came > 0) { const paid = Math.max(came * each, s.spentToday(PURPOSE) - waitOf().buying.spent); pending(null); got(came); charge(paid); const odd = surprise(n, each, came, paid, top); if (odd) stop(odd); }
        // Taken over before anything was clicked (Shop 1.0.9 says so): nothing was bought, so it starts again.
        else if (e.code === "hurt" && s.settle && ++taken <= 20) { pending(null); await pace(bot, "wait", 1000); continue; }
        throw e;
      }
      // Cut off right after the click (Shop 1.0.9): the bag and the balance tell, before anything is bought again.
      if (r?.code === "unknown" && s.settle) {
        const q = await s.settle(botId, { check: io.check });
        if (q.code !== "unknown") r = { got: (r.got || 0) + q.got, spent: (r.spent || 0) + q.spent, code: q.code === "nothing" ? "later" : q.code, why: q.why };
      }
      // Still no way to tell (no connection, say). What is noted above stays, and the next try starts by looking.
      if (r?.code === "unknown") throw new Later(`Looking again soon whether ${n} ${L(item)} were bought`, now() + 60000);
      // The inventory decides, not the answer. It may be a moment behind, and more may still be coming.
      let came = held(bot, item) - before;
      for (let i = 0, calm = 0; i < 20 && (came < (r?.got || 0) || calm < 3); i++) { await pace(bot, "wait", 250); io.check(); const h = held(bot, item) - before; calm = h === came ? calm + 1 : 0; came = h; }
      // So does the balance. A coin or two is rounding.
      const answered = Number.isFinite(r?.spent) ? r.spent : 0, now2 = told === null || (came <= 0 && !answered && r?.code) ? null : await balance(), drop = now2 === null ? 0 : told - now2;
      const paid = Math.max(drop > answered + COINS ? drop : answered, came > (r?.got || 0) && now2 === null ? came * each : 0);
      const lost = r?.code === "unclear" || came < (r?.got || 0) || (came <= 0 && paid > 0);
      charge(paid); pending(null); got(came);
      purse = Math.max(0, purse - paid);
      log("info", `[crafting] Order #${order.id}: bought ${came} ${item} for ${cash(paid)}${r?.code ? ` (${r.code})` : ""}`);
      if (lost) throw stop(`it isn't clear whether all ${n} ${L(item)} were paid for (${Math.max(0, came)} arrived, ${cash(paid)} spent)`);
      const odd = surprise(n, each, came, paid, top) || (r?.code === "too-many" ? `the shop sold more ${L(item)} than asked for (${came} for ${cash(paid)})` : null);
      if (odd) { const e = stop(odd); if (made < order.count) throw e; break; }
      if (came > 0) {
        sales = 0; dear = 0; short = 0; const once = !tried; tried = true;
        message(`Bought ${made} of ${order.count} ${L(item)} for ${cash(bill.spent)}`);
        if (r?.code || paid > came * each * 1.01 + COINS) chunk = stack; else if (n >= chunk) chunk *= 2;
        if (!once && emptySlots(bot) < 6) await putAway();
        continue;
      }
      if (r?.code === "not-sold") throw new Error(`the shop doesn't sell ${L(item)}`);
      if (r?.code === "refused" || ++dear > 2) throw new Error(`the shop didn't sell ${L(item)}${SAY(r) ? `: ${SAY(r)}` : ""}`);
      // Many servers show the balance in whole coins, so it can look like just enough when it isn't.
      // Counting that much less makes the next round sell one more.
      if (r?.code === "no-money") short += Math.max(0, money - n * each) + 1;
      else if (["over-cost", "price-changed"].includes(r?.code)) await look();
      else if (r?.code === "full") await putAway();
    }
    await putAway();
    return { made, ...bill };
  }

  const view = () => {
    const s = state(), worth = price(cfg().sell)?.sellEach || s.worth || 0, spent = spentToday();
    return { enabled: !!cfg().enabled, shop: !!shop(), stopped: s.stopped || null, shopStopped: shopStopped(), soldToday: soldToday(), notFor: purpose.tradeItems(), spentToday: Math.round(spent * 100) / 100, maySpend: worth ? Math.round((cfg().daily || 0) * worth * 100) / 100 : null };
  };
  return { run, wants, itself, rather, whyNot, costOf, view, resume: () => save({ stopped: null }), _soldToday: soldToday };
}

module.exports = { create, PURPOSE, cash };
