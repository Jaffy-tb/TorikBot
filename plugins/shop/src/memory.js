// What is known about a server's shop, kept in the database: the goods with the way to them, what things
// really cost and brought, what the server refused, which commands work, and what every purpose spent.
const HOUR = 3600000, day = (t = Date.now()) => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
const DEFAULTS = { shopCommand: "/shop", sellCommand: "/sell hand", balanceCommand: "", worthCommand: "/worth", refreshHours: 24 };
function create(db, server = () => "server", stackOf = () => 64) {
  const get = k => { try { return JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(k)?.value || "null"); } catch { return null; } };
  const put = (k, v) => db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(k, JSON.stringify(v));
  let all = null; db.onOtherWrite?.("shop_memory", () => { all = null; });   // written by another thread
  const book = () => all || (all = get("shop_memory") || {}), fresh = () => ({ at: 0, goods: {}, real: {}, no: {}, none: null, balance: null, sellHand: null }), mine = () => book()[server()] ||= fresh(), save = () => put("shop_memory", book());
  const settings = () => ({ ...DEFAULTS, ...(get("shop_settings") || {}) });
  function setSettings(v = {}) {
    const n = settings(); for (const k of ["shopCommand", "sellCommand", "balanceCommand", "worthCommand"]) if (v[k] !== undefined) { const s = String(v[k]).trim(); if (s ? !/^\/[^\r\n]{1,60}$/.test(s) : k === "shopCommand") throw new Error("Commands start with /, like /shop"); if (k === "sellCommand" && /\b(all|inventory|inv)\b/i.test(s)) throw new Error("Use a command that sells only what is in the hand, like /sell hand. One that sells everything would sell tools too."); n[k] = s; }
    if (v.refreshHours !== undefined) { const h = Number(v.refreshHours); if (!(h >= 1 && h <= 720)) throw new Error("Read again after 1 to 720 hours"); n.refreshHours = h; } put("shop_settings", n); return n;
  }
  const byItem = l => { const goods = {}; for (const g of l) (goods[g.item] ||= []).push({ path: g.path, via: g.via, slot: g.slot, count: g.count, buy: g.buy || null, sell: g.sell || null, how: g.how || {}, ...(g.opens ? { opens: true } : {}), stock: g.stock ?? null }); return goods; };
  function learn(r) { const m = mine(), goods = byItem(r.goods); Object.assign(m, { goods, at: Date.now(), none: null, pages: r.pages, cut: !!r.cut }); m.real = {}; m.part = null; save(); }
  // A reading that was cut off: what it has counts from now on, beside what an earlier whole reading knew.
  // again: when to go on with it. Without any progress it waits longer every time.
  function keep(r, { code = "later", why = "", wait = 0 } = {}) {
    const m = mine(), got = byItem(r.goods), was = m.goods, cheapest = l => Math.min(...(l || []).map(g => g.buy?.each ?? Infinity)), tries = r.fresh > 0 ? 0 : (m.part?.tries || 0) + 1;
    for (const n of Object.keys(got)) if (was[n] && cheapest(was[n]) !== cheapest(got[n])) delete m.real[n];
    const again = code === "later" ? Math.max(wait || 0, 30000 * 2 ** Math.min(tries, 6)) : code === "cut" ? 0 : 5000;
    Object.assign(m, { goods: m.at ? { ...was, ...got } : got, none: null, pages: r.part.pages.length, part: { ...r.part, began: m.part?.began || Date.now(), at: Date.now(), again: Date.now() + again, tries, why, items: Object.keys(got).length } }); save();
  }
  const part = () => { const p = mine().part; return p && Date.now() - p.began < Math.min(6, settings().refreshHours) * HOUR ? p : null; };
  const none = (why, code) => { Object.assign(mine(), { none: { why, code, at: Date.now() } }); save(); };
  // The cheapest way to buy an item, or the best one to sell it.
  const offers = (item, side) => (mine().goods[item] || []).filter(g => g[side]?.each >= 0 && !(side === "buy" && g.stock === 0)).sort((a, b) => side === "buy" ? a.buy.each - b.buy.each || (lotOf(a, item) - lotOf(b, item)) : b.sell.each - a.sell.each);
  const waysOf = (g, side) => (g.how?.[side] || []).map(h => h.count).filter(n => typeof n === "number" && n > 0);
  // What one click on it brings. Many menus name a price and a button, but not how many pieces a click buys: some give one,
  // some a whole stack. n: what to expect, most: the worst it could be. Only an earlier purchase of that very item, by that
  // very button, settles it. What other items of the shop did only makes the bot expect more, never less.
  const slotOf = (item, h) => `${item}:${h.button || 0}:${h.mode || 0}`;
  const askOf = h => `${h.button || 0}:${h.mode || 0}`;
  const opened = (c, h) => { const k = askOf(h), l = Object.entries(c.items || {}).filter(([n]) => n.endsWith(`:${k}`)); return c.asks?.[k] ?? (l.some(([, v]) => v === "window") && l.every(([, v]) => v === "window")); };
  // yes: that button opened a page for the amount. Once it has bought something right away instead, no other item counts on it.
  function asks(h, yes) { if (typeof h.count === "number") return; const c = mine().click ||= { items: {}, usual: 1 }, a = c.asks ||= {}, k = askOf(h); if (a[k] === false || a[k] === yes) return; a[k] = yes; save(); }
  function clickOf(item, g, h) {
    const c = mine().click || {}, was = c.items?.[slotOf(item, h)], full = Math.max(1, stackOf(item) || 64); if (was === "window") { const n = pressed(item, h) || 1; return { n, most: n, opens: true, known: true }; } if (was > 0) return { n: was, most: was, known: true };
    if (typeof h.count === "number" && h.count > 0) return { n: h.count, most: h.count, known: true }; if (g.opens) return { n: 1, most: 1, opens: true, known: true };
    // The same button on other things of this shop opens a page that asks how many: there the amount is set exactly.
    if (opened(c, h)) return { n: 1, most: 1, opens: true, usual: true, known: true };
    const n = Math.max(g.buy?.per || 0, g.count || 0, Math.min(c.usual || 1, full), 1); return { n, most: Math.max(n, full), known: false };
  }
  // What the button in the window behind it really brought, when that wasn't what the window said.
  const pressed = (item, h) => mine().click?.items?.[`${slotOf(item, h)}:page`] || null, press = (item, h, n) => { const c = mine().click ||= { items: {}, usual: 1 }; c.items[`${slotOf(item, h)}:page`] = n; save(); };
  // The last page of the shop that was opened for buying or wasn't clear, so that somebody can look at it.
  const unclear = v => { mine().page = { at: Date.now(), ...v }; save(); };
  const buttons = g => { const l = (g.how?.buy || []).filter(h => h.count !== "all"); return l.length ? l : [{ button: 0, mode: 0, count: null }]; };
  // n: how many pieces really came, or "window" when it asked how many.
  function clicked(item, h, n) { const c = mine().click ||= { items: {}, usual: 1 }; c.items[slotOf(item, h)] = n; if (typeof h.count !== "number" && n > 1) c.usual = Math.max(c.usual || 1, n >= stackOf(item) ? 64 : n); save(); }
  const lotOf = (g, item) => g.via === "window" ? 1 : Math.min(...buttons(g).map(h => clickOf(item, g, h).n)), mostOf = (g, item) => g.via === "window" ? 1 : Math.min(...buttons(g).map(h => clickOf(item, g, h).most));
  // The most one click has bought so far, or what the menu offers for one: how long a bigger order takes.
  const stepOf = (g, item) => Math.max(lotOf(g, item), g.via === "window" ? 64 : 1, ...waysOf(g, "buy"), mine().step || 1), step = n => { const m = mine(); if (n > (m.step || 1)) { m.step = n; save(); } };
  function price(item) {
    const m = mine(), b = offers(item, "buy")[0], s = offers(item, "sell")[0], r = m.real[item] || {}, no = side => (m.no[`${side}:${item}`]?.until || 0) > Date.now(), read = m.at > 0 || !!m.none && !m.part;
    return { sells: !read ? null : !!b && !no("buy"), buyEach: r.buy ?? b?.buy.each ?? null, lot: b ? lotOf(b, item) : 1, most: b ? mostOf(b, item) : null, step: b ? stepOf(b, item) : 1, sellEach: no("sell") ? 0 : r.sell ?? s?.sell.each ?? null, stock: b?.stock ?? null, proven: { buy: r.buy !== undefined, sell: r.sell !== undefined }, at: (m.part && Object.values(m.part.goods).some(l => l.some(g => g.item === item)) ? m.part.at : m.at) || m.none?.at || 0 };
  }
  const real = (item, side, each) => { const m = mine(); (m.real[item] ||= {})[side] = Math.round(each * 1e4) / 1e4; save(); };
  const refuse = (item, side, why, ms) => { mine().no[`${side}:${item}`] = { until: Date.now() + ms, why: String(why || "").slice(0, 160) }; save(); }, refused = (item, side) => { const n = mine().no[`${side}:${item}`]; return n && n.until > Date.now() ? n : null; };
  const allow = (item, side) => { if (mine().no[`${side}:${item}`]) { delete mine().no[`${side}:${item}`]; save(); } };
  // Something about a purchase wasn't as expected: that bot buys nothing more until somebody has looked and allows it again.
  const stop = (bot, why, item) => { (mine().stops ||= {})[bot] = { at: Date.now(), why: String(why).slice(0, 240), item }; save(); }, stops = () => mine().stops || {}, stopped = bot => stops()[bot] || null, release = bot => { if (stopped(bot)) { delete mine().stops[bot]; save(); } };
  // A click that buys, written down before it goes out and crossed out once it is known what came of it. What is still there
  // after the bot was taken away, a lost connection, or a restart of the program or of the thread the bot runs in, is looked into
  // before that bot buys anything else. Kept apart from the rest, so that writing it costs nothing.
  const waits = () => get("shop_waiting") || {}, waiting = bot => waits()[server()]?.[bot] || null;
  const await_ = (bot, v) => { const w = waits(), m = w[server()] ||= {}; if (!v && !m[bot]) return; if (v) m[bot] = { at: Date.now(), ...v }; else delete m[bot]; put("shop_waiting", w); };
  // ---- What was spent and earned, per purpose
  const ledger = () => get("shop_ledger") || {};
  function note(purpose, { spent = 0, earned = 0, item, count, bot }) {
    const l = ledger(), p = l[purpose] ||= { spent: 0, earned: 0, day: day(), daySpent: 0, dayEarned: 0, last: [] }; if (p.day !== day()) Object.assign(p, { day: day(), daySpent: 0, dayEarned: 0 }); const r = n => Math.round(n * 100) / 100;
    // All of it by item as well, as the last few are not the whole story. What there was before begins with what is still in that list.
    if (!p.items) { p.items = {}; for (const x of p.last) if (x.spent !== undefined && x.item) { const e = p.items[x.item] ||= { count: 0, spent: 0 }; e.count += x.count; e.spent = r(e.spent + x.spent); } }
    if (spent && item) { const e = p.items[item] ||= { count: 0, spent: 0 }; e.count += count || 0; e.spent = r(e.spent + spent); }
    p.spent = r(p.spent + spent); p.earned = r(p.earned + earned); p.daySpent = r(p.daySpent + spent); p.dayEarned = r(p.dayEarned + earned); p.last = [{ at: Date.now(), bot, item, count, ...(spent ? { spent: r(spent) } : {}), ...(earned ? { earned: r(earned) } : {}) }, ...p.last].slice(0, 30); put("shop_ledger", l);
  }
  const spent = purpose => { const p = ledger()[purpose]; return { spent: p?.spent || 0, earned: p?.earned || 0, today: p?.day === day() ? p.daySpent : 0, earnedToday: p?.day === day() ? p.dayEarned : 0, last: p?.last || [], items: p?.items || null }; };
  const stale = () => { const m = mine(); return m.part ? Date.now() >= m.part.again : m.none ? Date.now() - m.none.at > (m.none.code === "later" ? 0.1 : 6) * HOUR : Date.now() - m.at > settings().refreshHours * HOUR; };
  return { settings, setSettings, mine, save, learn, keep, part, none, offers, price, step, clickOf, asks, buttons, clicked, pressed, press, unclear, waiting, await_, stop, stops, stopped, release, real, refuse, refused, allow, note, spent, ledger, stale, forget: () => { const s = mine().stops; book()[server()] = { ...fresh(), ...(s ? { stops: s } : {}) }; save(); } };
}
module.exports = { create, DEFAULTS };
