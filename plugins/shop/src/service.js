// TorikBotShared.shop: what other plugins call. One thing at a time per bot, and one bot reads the menu for all.
const { listen, askBalance, amounts, NO_SUCH } = require("./money");
const { createMenu, err } = require("./menu");
const { look } = require("./look");
const { createTrade, refusal, deal, near, pieces } = require("./trade");
const words = n => String(n).replace(/_/g, " "), wait = ms => new Promise(r => setTimeout(r, ms));
// Easy to come by, so their price is asked for when the menu names none.
const ASK = ["cobblestone", "dirt", "sand", "gravel", "oak_log", "birch_log", "spruce_log", "coal", "raw_iron", "iron_ingot", "raw_copper", "raw_gold", "gold_ingot", "redstone", "lapis_lazuli", "diamond", "sugar_cane", "wheat", "andesite", "granite", "diorite", "cobbled_deepslate", "leather", "beef", "clay_ball"];

function createService({ mem, botOf, log = () => {}, askList = ASK, patience = 300000 }) {
  const ears = new Map(), lines = new Map(), busy = new Set(), blocked = new Map(), money = new Map(); let reading = null;
  const hear = bot => { let e = ears.get(bot); if (!e) { e = listen(bot); ears.set(bot, e); bot.once("end", () => { e.stop(); ears.delete(bot); }); } return e; };
  // Calls for the same bot wait for each other.
  function inLine(id, fn) { const before = lines.get(id) || Promise.resolve(), run = before.catch(() => {}).then(fn); const tail = run.catch(() => {}); lines.set(id, tail); tail.then(() => { if (lines.get(id) === tail) lines.delete(id); }); return run; }
  async function withBot(id, { check = () => {}, say = () => {} } = {}, fn) {
    return inLine(id, async () => {
      check(); const bot = botOf(id); if (!bot?.entity) throw err("the bot isn't in the game", "gone"); busy.add(id); const e = hear(bot), menu = createMenu(bot, { ears: e, check, log });
      const balance = async (again = false) => { const m = money.get(id); if (!again && m && Date.now() - m.at < 20000) return m.n; if (mem.mine().balance === false && (mem.mine().balanceAt || 0) > Date.now() - 3600000) return null; const r = await askBalance(bot, e, { first: mem.settings().balanceCommand || mem.mine().balance || null, check: menu.live }); if (r) { money.set(id, { n: r.n, at: Date.now() }); if (mem.mine().balance !== r.command) { mem.mine().balance = r.command; mem.save(); } return r.n; } if (!mem.mine().balance) { mem.mine().balance = false; mem.mine().balanceAt = Date.now(); mem.save(); } return null; };
      try { return await fn({ id, bot, menu, ears: e, balance, say }); }
      finally { try { await menu.close(); } catch {} menu.end(); busy.delete(id); }
    });
  }
  // What the server would pay, asked with /worth, when the menu names no selling price at all.
  async function askWorth({ bot, ears, menu }) {
    const m = mem.mine(), cmd = mem.settings().worthCommand; if (!cmd || !mem.settings().sellCommand || Object.values(m.goods).flat().some(g => g.sell) || (m.worthAt || 0) > Date.now() - 24 * 3600000) return; m.worthAt = Date.now(); let quiet = 0;
    for (const item of askList) {
      menu.live(); const at = Date.now(); bot.chat(`${cmd} ${item}`); let t = null; for (const end = at + 3000; Date.now() < end && !t;) { await wait(50); t = ears.since(at).find(x => /worth|price|value|sell|\d/i.test(x) || NO_SUCH.test(x)); }
      if (t && NO_SUCH.test(t)) break; if (!t) { if (++quiet > 2) break; continue; } const l = amounts(t).filter(a => !a.other), each = l.find(a => a.money && /^\s*(each|per|\/|for one|ea\b)/i.test(t.slice(a.end))) || (l.filter(a => a.money).length === 1 && !/stack|\b64\b/i.test(t) ? l.find(a => a.money) : null);
      if (each && !/can(?:'?t|not)|no (price|value|worth)/i.test(t)) { (m.goods[item] ||= []).push({ path: [], via: "worth", count: 1, buy: null, sell: { each: each.n, price: each.n, per: 1 }, how: {}, stock: null }); } await menu.wait(1000);
    }
    mem.save();
  }
  async function readNow(x) {
    try {
      const r = await look(x.menu, mem.settings().shopCommand, { say: x.say, log, part: mem.part() }); if (r.part && r.goods.length) { mem.keep(r, { code: "cut", why: "it takes longer than one reading" }); log("info", `read a part of the shop: ${count()} things on ${r.pages} pages so far`); return state(); } if (!r.goods.length) { mem.none("the shop's menu has no prices the bot understands", "no-shop"); } else { mem.learn(r); log("info", `read the shop: ${Object.keys(mem.mine().goods).length} things on ${r.pages} pages${r.cut ? ", not all of it" : ""}`); }
    } catch (e) {
      if (e.code === "bought") { mem.stop(x.id, e.message, e.item); log("warn", `${e.message}. Buying is stopped for this bot until somebody has looked`); }
      // Cut off in the middle: what it has read stays, and the next reading goes on from there.
      if (e.goods?.length && e.code !== "place") { mem.keep(e, { code: e.code === "no-shop" ? "later" : e.code || "stopped", why: e.message, wait: e.wait }); log("info", `the reading of the shop was cut off (${e.message}). ${count()} things on ${e.part.pages.length} pages are kept, the rest comes next time`); if (["later", "no-shop", "changed"].includes(e.code)) throw err(e.message, "later"); throw e; }
      if (!["no-shop", "place", "later"].includes(e.code)) throw e; if (!mem.mine().at || e.code !== "later") mem.none(e.message, e.code); if (e.code === "place") throw e; if (e.code === "later") throw e; }
    await askWorth(x); return state();
  }
  const count = () => Object.keys(mem.mine().goods).length;
  const state = () => { const m = mem.mine(), some = count() > 0; return { ok: some, code: some ? null : m.none?.code || (m.at ? null : "unread"), why: some ? null : m.none?.why || null, goods: count(), partial: !!m.part, at: m.part?.at || m.at || m.none?.at || 0 }; };
  function look_(id, { items = null, check, say, force = false } = {}, again = 0) {
    const m = mem.mine(); if (!force && !mem.stale() && (m.none || m.at || m.part)) return Promise.resolve(state());
    // Another bot reads it already. When that one is cut off, this one goes on.
    if (reading) { const over = () => mem.mine().part && mem.stale() && again < 3 ? look_(id, { items, check, say }, again + 1) : state(); return reading.then(over, over); }
    const run = withBot(id, { check, say }, readNow); reading = run; const over = () => { if (reading === run) reading = null; }; run.then(over, over);
    return run.catch(e => { if (e.code === "place" || e.code === "later") { const s = state(); return { ...s, ok: e.code === "later" && s.partial && s.ok, code: e.code, why: e.message }; } throw e; });
  }
  const need = purpose => { if (!purpose || typeof purpose !== "string") throw new Error("buying and selling need a purpose"); };
  const key = (id, item) => `${id}:${item}`;
  async function buy(id, item, n, { maxCost = Infinity, mostCost, purpose, check, say } = {}) {
    need(purpose); n = Math.floor(n); if (!(n > 0) || !(maxCost > 0)) return { got: 0, spent: 0, code: "over-cost", why: "nothing may be spent" };
    const b = blocked.get(key(id, item)); if (b > Date.now()) return { got: 0, spent: 0, code: "unclear", why: "an earlier purchase of it is still unclear" };
    const off = () => { const s = mem.stopped(id); return s && { got: 0, spent: 0, code: "stopped", why: `buying is stopped for this bot: ${s.why}. Look at it on the Shop page and allow it again there` }; }; if (off()) return off();
    const s = await look_(id, { check, say }); if (!s.ok) return { got: 0, spent: 0, code: s.code === "place" ? "place" : "no-shop", why: s.why }; if (!mem.offers(item, "buy").length && s.partial && !mem.mine().at) return { got: 0, spent: 0, code: "later", why: `the shop isn't read to its end yet, and ${words(item)} hasn't come up so far` }; if (!mem.offers(item, "buy").length) return { got: 0, spent: 0, code: "not-sold", why: `the shop doesn't sell ${words(item)}` };
    return withBot(id, { check, say }, async x => {
      if (off()) return off();
      if (mem.waiting(id)) {   // first what became of the one before
        const q = await settleIn(x); if (q.code === "unknown") return { got: 0, spent: 0, code: "unknown", why: q.why };
        if (q.got && q.item === item) return { got: 0, spent: 0, code: "settled", why: `an earlier purchase of ${q.got} ${words(item)} went through after all, so nothing was bought again`, late: q };
        if (blocked.get(key(id, item)) > Date.now()) return { got: 0, spent: 0, code: "unclear", why: q.why };
      }
      const T = createTrade(x.bot, { ...x, mem, log }); T.onRelook(async () => { await readNow(x); return mem.offers(item, "buy").length > 0; }); T.onSend(v => mem.await_(id, { ...v, purpose })); let r;
      try { r = await T.buy(item, n, { maxCost, ...(mostCost > 0 ? { mostCost } : {}) }); } catch (e) { return cutOff(x, T, item, n, purpose, e); } mem.await_(id, null);
      const { surprise, ...said } = r; r = said; if (surprise) { mem.stop(id, surprise, item); log("warn", `buying is stopped for this bot until somebody has looked: ${surprise}`); } money.delete(id); if (r.code === "unclear") blocked.set(key(id, item), Date.now() + 30 * 60000); if (r.got || r.spent) { mem.note(purpose, { spent: r.spent, item, count: r.got, bot: id }); log("info", `bought ${r.got} ${words(item)} for ${r.spent}`); } if (r.code) log(r.code === "unclear" ? "warn" : "info", `buying ${words(item)}: ${r.why}`); return r;
    });
  }
  // A purchase that was cut off: Combat took the bot, the caller stopped it, the connection was lost, the menu changed. What it had
  // bought by then is bought, whatever the reason, and a click that was out may still bring something. The answer says what
  // really came. "unknown": nobody can tell yet; settle() finds out later. Only when nothing was bought does the error itself go on.
  async function cutOff(x, T, item, n, purpose, e) {
    const out = T.sent(), t = T.tally(), carried = () => { try { return x.menu.carried(item); } catch { return 0; } }, soft = ["changed", "unread", "no-shop", "later", "place"].includes(e.code); let late = 0, no = null, paid = null;
    await x.menu.close().catch(() => {});
    if (out) {
      const said = () => x.ears.since(out.at); for (const end = Date.now() + (x.menu.cancelled() ? 4000 : 15000); Date.now() < end && x.bot.entity;) { late = carried() - out.had; if (late > 0 && late >= (pieces(said()) || 0)) { await wait(400); if (carried() - out.had === late) break; } if (late <= 0 && (no = refusal(said()))) break; await wait(50); }
      late = Math.max(0, carried() - out.had); if (late) no = null; paid = late ? near(deal(said()), late * (out.each || 0)) ?? late * (out.each || 0) : 0;
    } else late = t.got ? Math.max(0, carried() - t.start - t.got) : 0, paid = late * (mem.price(item).buyEach || 0);
    const got = t.got + late, spent = Math.round((t.spent + paid) * 100) / 100, open = !!out && !late && !no;
    money.delete(x.id); if (got || spent) { mem.note(purpose, { spent, item, count: got, bot: x.id }); log("info", `bought ${got} ${words(item)} for ${spent}, then it was cut off: ${e.message}`); }
    mem.await_(x.id, open ? { ...out, purpose, balance: t.balance, got: 0, spent: 0 } : null); if (open) { log("warn", `cut off right after a click for ${out.expect} ${words(item)} (${e.message}). Whether it was bought shows later`); }
    if (out && late > out.expect && got > n) mem.stop(x.id, `one click bought ${late} ${words(item)}, not ${out.expect}`, item);
    if (!out && !got && soft && !["later", "place"].includes(e.code)) mem.refuse(item, "buy", e.message, e.code === "changed" ? 5 * 60000 : 3600000);   // a page that moved is no reason to do without for long: meanwhile 40 pistons were bought whole, as redstone and logs counted as not for sale (live, 2026-12-30)
    if (soft) log("warn", `buying ${words(item)}: ${e.message}`);
    const code = open ? "unknown" : got >= n ? null : no ? no.code : e.code === "place" ? "place" : soft ? "refused" : "later", r = { got, spent, code, why: code === null ? null : open ? `cut off right after the click (${e.message}), so it isn't known whether it was bought` : no ? no.t : e.message };
    if (x.menu.cancelled() || (!got && !open && !no && !soft)) throw Object.assign(e, { purchase: r }); return r;
  }
  // Finds out what became of such a purchase, by the bag and the balance. While Combat has the bot it waits. Resolves { item, got, spent, code, why }.
  // code null: it went through. "nothing": it didn't. "unclear": paid, but the goods aren't in the bag. "unknown": still no way to tell.
  async function settleIn(x) {
    const o = mem.waiting(x.id); if (!o) return { got: 0, spent: 0, code: "nothing", why: null }; const end = (got, spent, code, why) => { mem.await_(x.id, null); money.delete(x.id); got += o.got || 0; spent = Math.round((spent + (o.spent || 0)) * 100) / 100; if (got || spent) mem.note(o.purpose, { spent, item: o.item, count: got, bot: x.id }); if (code === "unclear") blocked.set(key(x.id, o.item), o.at + 30 * 60000); log(code === "unclear" ? "warn" : "info", why); return { item: o.item, got, spent, code, why }; };
    await x.menu.done(); const have = Math.max(0, x.menu.carried(o.item) - o.had), b = await x.balance(true), drop = b === null || o.balance == null ? null : o.balance - b, cost = (o.each || 0) * o.expect, r2 = n => Math.round(n * 100) / 100, what = `${o.expect} ${words(o.item)}`;
    if (have && (drop === null || cost < 2 || drop >= o.each * have * 0.5 - 1)) return end(have, r2(near(drop, o.each * have) ?? o.each * have), null, `the purchase that was cut off went through: ${have} ${words(o.item)}`);
    if (drop !== null && (cost < 2 || drop < cost * 0.5)) return end(0, 0, o.got ? null : "nothing", `the purchase of ${what} that was cut off didn't go through`);
    if (drop !== null) return end(0, r2(Math.min(drop, cost)), "unclear", `${what} were paid for, but they aren't in the bag`);
    if (Date.now() - o.at > 30 * 60000) return end(0, 0, "unclear", `it never showed whether ${what} were bought`); return { item: o.item, got: 0, spent: 0, code: "unknown", why: `it still isn't known whether ${what} were bought` };
  }
  async function settle(id, { check = () => {}, say } = {}) {
    if (!mem.waiting(id)) return { got: 0, spent: 0, code: "nothing", why: null };
    for (const end = Date.now() + patience;;) {
      check(); let e; if (botOf(id)?.torikHold) e = err("another plugin has the bot", "hurt");
      else try { return await withBot(id, { check, say }, settleIn); } catch (x) { check(); e = x; }
      if (!["hurt", "later", "gone"].includes(e.code)) throw e; if (e.code !== "hurt" || Date.now() > end) return { item: mem.waiting(id)?.item, got: 0, spent: 0, code: "unknown", why: `it isn't known yet whether it was bought: ${e.message}` }; await wait(500);
    }
  }
  // Selling needs a core that holds the hand still and asks the server before and after. An older one could sell what was in the hand before.
  const OLD = "selling needs TorikBot core rc.126 or newer. Update TorikBot first; reading the shop and buying work without it";
  const canSell = () => { try { const h = require("./core-lib")("hands"); return ["steady", "commandDone", "wrongHand"].every(k => typeof h[k] === "function"); } catch { return false; } };
  const price = item => { const p = mem.price(item); return canSell() ? p : { ...p, sellEach: 0 }; };
  async function sell(id, item, n, { purpose, check, say } = {}) {
    need(purpose); if (!canSell()) { log("warn", OLD); return { sold: 0, earned: 0, code: "not-bought", why: OLD }; } n = Math.floor(n); if (!(n > 0)) return { sold: 0, earned: 0, code: "none", why: "nothing to sell" };
    if (lib_GEAR().test(item)) return { sold: 0, earned: 0, code: "not-bought", why: "tools and armor are never sold" };
    return withBot(id, { check, say }, async x => { const T = createTrade(x.bot, { ...x, mem, log }); let r; try { r = await T.sell(item, n); } catch (e) { if (!["changed", "unread", "no-shop", "later", "full", "hand-changed", "place"].includes(e.code)) throw e; r = { sold: 0, earned: 0, code: e.code === "hand-changed" ? e.code : "no-answer", why: e.message }; } money.delete(id); if (r.sold) { mem.note(purpose, { earned: r.earned, item, count: r.sold, bot: id }); log("info", `sold ${r.sold} ${words(item)} for ${r.earned}`); } if (r.code) log("info", `selling ${words(item)}: ${r.why}`); return r; });
  }
  const lib_GEAR = () => require("./core-lib")("hands").GEAR;
  const balance = (id, { check } = {}) => { const m = money.get(id); if (m && Date.now() - m.at < 20000) return Promise.resolve(m.n); return withBot(id, { check }, x => x.balance(true)).catch(e => { if (e.code) return null; throw e; }); };
  return { version: 1, stopped: id => mem.stopped(id)?.why || null, allowBuying: id => mem.release(id), price, cannotSell: () => canSell() ? null : OLD, items: side => Object.keys(mem.mine().goods).filter(i => price(i)[side === "sell" ? "sellEach" : "buyEach"] > 0 && mem.offers(i, side === "sell" ? "sell" : "buy").length), look: look_, state, balance, buy, settle, sell, spentToday: p => mem.spent(p).today, ledger: p => mem.spent(p), busy: id => busy.has(id) || lines.has(id) };
}
module.exports = { createService, ASK };
