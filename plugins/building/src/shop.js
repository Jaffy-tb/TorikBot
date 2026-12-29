// The server's shop as another way to get materials (build setting "shop"). For everything a bot needs it
// weighs gathering against buying, and against gathering something that sells well first, by the time each
// takes. It learns from what trips and purchases really took. The menus themselves are the Shop plugin's work.
const words = n => String(n).replace(/_/g, " "), round = n => Math.round(n * 100) / 100;
// Seconds for one, until real trips say otherwise.
const FIRST = { dirt: 0.8, sand: 0.8, red_sand: 1.5, gravel: 0.8, cobblestone: 1.2, cobbled_deepslate: 1.8, andesite: 1.8, diorite: 1.8, granite: 1.8, tuff: 2.5, clay_ball: 1.5, coal: 5, raw_copper: 5, raw_iron: 8, raw_gold: 20, redstone: 4, lapis_lazuli: 8, diamond: 70, emerald: 150, obsidian: 25, leather: 20, white_wool: 8, feather: 12, sugar_cane: 3 };
const TRIP = 180, SMELT = 3.5, OPEN = 12, ORDER = 1.6, SALE = 3, SURE = 0.8, STACKS = 12, LONGEST = 45 * 60;
const GEAR = /_(pickaxe|axe|shovel|hoe|sword|spear|helmet|chestplate|leggings|boots)$/;   // what it gathers to sell is only ever what it got for that
const NEVER = /_(pickaxe|axe|shovel|hoe|sword|spear|helmet|chestplate|leggings|boots|bed)$|bucket$|shulker_box$|^(crafting_table|furnace|coal|charcoal|torch|stick|bow|crossbow|arrow|spectral_arrow|shield|trident|mace|elytra|totem_of_undying|shears|flint_and_steel|fishing_rod|ender_pearl|ender_chest|firework_rocket|experience_bottle|enchanted_book|name_tag|saddle|lead)$/;
const took = s => s < 90 ? `${Math.max(1, Math.round(s))} seconds` : s < 5400 ? `${Math.round(s / 60)} minutes` : `${Math.round(s / 360) / 10} hours`;

// How long things really take, kept over restarts. db: { get(), put(v) }
function createPace(db) {
  let all = null; const book = () => all || (all = db.get() || {}), clamp = n => Math.max(0.05, Math.min(3600, n));
  return { one: item => book()[item]?.s ?? FIRST[item] ?? (/_log$/.test(item) ? 2.5 : 5), trip: () => book().$trip?.s ?? TRIP, buying: () => book().$order?.s ?? ORDER,
    // seconds for n of them. Nothing found at all counts as slower than that.
    note(item, seconds, n) { if (!(seconds > 0)) return; const had = book()[item], one = clamp(n > 0 ? seconds / n : Math.max(seconds, (had?.s || 0) * 1.5)); const w = n > 0 ? Math.max(0.25, Math.min(0.7, n / 64)) : 0.5; book()[item] = { s: round(had ? had.s * (1 - w) + one * w : one), n: (had?.n || 0) + Math.max(0, n) }; db.put(book()); } };
}

// What to buy, what to gather and what to sell first. Everything it needs to know comes in, so it can be tested alone.
//   list: [{ item, count }] · have: Map of what it carries · money, limit: what it has and what may still be spent
//   price(item), sells: names the shop buys · can(item): it can be got without the shop · raw(list, have, bring): the raw things for it
//   keep(item): not for sale
function choose({ list, have = new Map(), money, limit = Infinity, price, stock = [], sells = [], can, raw, smelts = () => 0, pace, keep = () => false }) {
  const purse = Math.max(0, Math.min(money ?? 0, limit)), out = { buy: [], earn: null, notes: [], gather: [], cannot: [] }, sold = n => { const p = price(n); return p.sells && p.buyEach >= 0 ? p : null; }, rawTime = l => l.reduce((t, r) => t + r.count * pace.one(r.item), 0);
  const parts = new Map(), entries = [], buyTime = (n, item) => Math.ceil(n / Math.max(1, item.p?.step || 64)) * pace.buying();   // step: what one click buys
  const bring = new Set(stock.filter(n => sold(n)));
  const put = (item, count, whole) => { const e = entries.find(x => x.item === item); if (e) { e.count += count; return; } entries.push({ item, count, whole }); };
  for (const x of list) {
    if (sold(x.item)) { put(x.item, x.count, true); continue; }
    // Not sold as it is: then what it is made of.
    const need = raw([x], have, bring); if (need.some(r => r.cannot || (!can(r.item) && !sold(r.item)))) { if (!can(x.item)) { out.cannot.push(x); out.notes.push({ item: x.item, way: "none", why: "the shop doesn't sell it, nor what it takes to make it" }); } else out.gather.push(x); continue; }
    out.gather.push(x); for (const r of need) if (sold(r.item)) { parts.set(r.item, x.item); put(r.item, r.count, false); }
  }
  for (const e of entries) {
    const p = price(e.item), lot = Math.max(1, p.lot || 1); e.p = p; e.n = Math.ceil(e.count / lot) * lot; e.lot = lot; e.cost = e.n * p.buyEach; e.fast = buyTime(e.n, e);
    e.slow = !can(e.item) ? Infinity : rawTime(raw([{ item: e.item, count: e.count }], new Map(), new Set())) + smelts([{ item: e.item, count: e.count }]) * SMELT;
  }
  const waysOut = entries.filter(e => e.slow < Infinity), other = out.gather.length > 0 && !entries.some(e => !e.whole && e.slow === Infinity && out.gather.length === 1);
  // The way out and back costs time too: only worth it when something has to be gathered anyway.
  const share = other || !waysOut.length ? 0 : pace.trip() / waysOut.length, gain = e => (e.slow === Infinity ? Infinity : e.slow + share - e.fast);
  const order = entries.filter(e => e.slow === Infinity || e.fast + OPEN / entries.length < (e.slow + share) * SURE).sort((a, b) => (b.slow === Infinity) - (a.slow === Infinity) || (a.slow === Infinity ? a.cost - b.cost : gain(b) / Math.max(1e-9, b.cost) - gain(a) / Math.max(1e-9, a.cost)));
  // How fast can it earn? The best thing to gather and sell, in money a second.
  let best = null; for (const n of sells) { if (keep(n) || GEAR.test(n) || !can(n)) continue; const v = price(n).sellEach; if (!(v > 0)) continue; const l = raw([{ item: n, count: 64 }], new Map(), new Set()); if (l.some(r => r.cannot)) continue; const s = (rawTime(l) + smelts([{ item: n, count: 64 }]) * SMELT + SALE) / 64, rate = v / s; if (!best || rate > best.rate) best = { item: n, each: v, rate, s }; }
  let left = purse, short = 0; const later = []; const room = limit - purse; let more = Math.max(0, room);   // what may still be spent of money it first has to earn
  const slowNote = e => e.slow === Infinity ? "it can't be gathered" : `gathering takes about ${took(e.slow + share)}`;
  for (const e of order) {
    const n = Math.min(e.n, Math.floor((left + 1e-6) / Math.max(1e-9, e.p.buyEach) / e.lot) * e.lot);
    if (n > 0) { const cost = n * e.p.buyEach; left -= cost; out.buy.push({ item: e.item, count: n, each: e.p.buyEach, cost: round(cost), for: parts.get(e.item) || null }); out.notes.push({ item: e.item, way: "buy", why: `${slowNote(e)}, buying takes ${took(e.fast + OPEN)}` }); }
    const rest = e.n - n; if (!rest) continue; const cost = rest * e.p.buyEach, earn = best ? cost / best.rate : Infinity, slow = e.slow === Infinity ? Infinity : e.slow * rest / e.n;   // earning takes a trip as well
    if (best && cost <= more + 1e-6 && (slow === Infinity || earn + e.fast < slow * SURE)) { short += cost; more -= cost; later.push({ item: e.item, count: rest, for: parts.get(e.item) || null }); out.notes.push({ item: e.item, way: "earn", why: `${slowNote(e)}, so it gathers ${words(best.item)} and sells that first, about ${took(earn + e.fast)}` }); }
    else { const why = e.slow === Infinity ? !best ? "the bot has too little money, and nothing it can gather sells" : `it costs ${round(cost)}, more than may be spent` : `buying costs ${round(cost)}, ${cost > more + left ? "more than may be spent" : "and earning that takes longer"}`; out.notes.push({ item: e.item, way: e.slow === Infinity ? "none" : "gather", why }); if (e.whole) (e.slow === Infinity ? out.cannot : out.gather).push({ item: e.item, count: Math.min(rest, e.count) }); else if (e.slow === Infinity) { const x = parts.get(e.item); const i = out.gather.findIndex(g => g.item === x); if (i >= 0) out.cannot.push(...out.gather.splice(i, 1)); } }
  }
  for (const e of entries) if (!order.includes(e)) { out.notes.push({ item: e.item, way: "gather", why: `gathering takes about ${took(e.slow + share)}, buying isn't much faster` }); if (e.whole) out.gather.push({ item: e.item, count: e.count }); }
  if (short > 0) { const count = Math.min(Math.ceil(short * 1.03 / best.each), STACKS * 64, Math.max(16, Math.floor(LONGEST / best.s))); out.earn = { item: best.item, count, each: best.each, money: round(short), seconds: Math.round(count * best.s), list: later }; }
  return out;
}

// One bot's side of it. o: { bot, id, settings(), team, purpose, lib, shared(), handmade, own (alone.js), carried(n), keeps(item), pace, log, now }
function createBuyer(o) {
  const { bot, id, settings, team } = o, now = o.now || Date.now, log = o.log || (() => {}), S = () => settings().shop ? o.shared().shop || null : null, notes = () => team.shopNotes ||= new Map(), held = () => team.shopHeld ||= new Map();
  let sellable = { at: 0, list: [] }, later = 0, asked = { key: "", until: 0 };
  const carriedAll = () => { const m = new Map(); for (const i of bot.inventory.items()) if (o.plain(i)) m.set(i.name, (m.get(i.name) || 0) + i.count); return m; };
  const raw = (list, have, bring) => { const p = o.handmade.plan(bot.registry, list, new Map(have), { bench: false, bring: bring || new Set() }); return [...p.raw].map(([item, count]) => ({ item, count })).concat([...p.cannot].map(([item, count]) => ({ item, count, cannot: true }))); };
  const smelts = list => { try { return o.handmade.plan(bot.registry, list, new Map(), { bench: false }).steps.reduce((n, s) => n + (s.kind === "smelt" ? s.count : 0), 0); } catch { return 0; } };
  const spent = () => S()?.ledger(o.purpose) || { spent: 0, earned: 0 };
  // What may still be spent: the limit, plus what the crew earned by selling, minus what others are spending right now.
  const allowed = () => { const s = settings(), l = spent(); if (s.shopLimit === null || s.shopLimit === undefined) return Infinity; let r = 0; for (const [b, n] of held()) if (b !== id) r += n; return Math.max(0, s.shopLimit + l.earned - l.spent - r); };
  const tell = l => { for (const n of l) notes().set(n.item, { ...n, at: now(), bot: id }); for (const [k, n] of notes()) if (n.at < now() - 3600000) notes().delete(k); };
  // Several bots, one shopping list: what one of them is buying or earning for, the others leave alone.
  const orders = () => team.shopOrders ||= new Map(), shared = n => (o.open?.(n) ?? 0) < Infinity, claim = (l, ms) => { l = l.filter(b => shared(b.for || b.item)); if (l.length) orders().set(id, l.map(b => ({ item: b.for || b.item, count: b.for ? Infinity : b.count, until: now() + ms }))); else orders().delete(id); };
  function open(x) { if (o.open && !shared(x.item)) return x.count; let n = Math.min(x.count, o.open?.(x.item) ?? Infinity); for (const [b, l] of orders()) if (b !== id && team.carrying.has(b)) for (const c of l) if (c.item === x.item && c.until > now()) n -= c.count; return Math.max(0, n); }
  const io = (i = o.io()) => { return { check: i.check, say: t => i.say(t) }; };
  // Can the shop help with this at all? From memory: no menu is opened for it.
  function sells(item) {
    const shop = S(); if (!shop) return false; const p = shop.price(item); if (p.sells === null) return null; if (p.sells) return true;
    try { const stock = new Set(shop.items("buy")), l = raw([{ item, count: 1 }], new Map(), stock); return l.length > 0 && l.every(r => !r.cannot && (stock.has(r.item) || o.own.possible(r.item))) && l.some(r => stock.has(r.item)); } catch { return false; }
  }
  function forSale(shop) { if (now() - sellable.at > 600000) sellable = { at: now(), list: shop.items("sell").filter(n => { try { return !GEAR.test(n) && !o.notForMoney?.(n) && o.own.possible(n); } catch { return false; } }) }; return sellable.list; }
  // Things in its bag that nothing needs: the first money there is.
  async function sellSpare(shop, most = Infinity) {
    let earned = 0; for (const [n, c] of carriedAll()) { if (earned >= most) break; if (o.keeps(n) || NEVER.test(n) || bot.registry.foodsByName?.[n] || !(shop.price(n).sellEach > 0)) continue; const r = await shop.sell(id, n, c, { purpose: o.purpose, ...io() }); earned += r.earned; if (r.code === "no-answer") break; } return earned;
  }
  const keepBack = () => Math.max(0, settings().shopKeep || 0);
  async function plan(shop, list, i) {
    const balance = await shop.balance(id, io(i)); if (balance === null) { tell(list.map(x => ({ item: x.item, way: "gather", why: "the server doesn't tell how much money the bot has" }))); return null; }
    list = list.map(x => ({ ...x, count: open(x) })).filter(x => x.count > 0); if (!list.length) { claim([]); return { buy: [], earn: null, notes: [], gather: [], cannot: [], balance }; }
    const p = choose({ list, have: carriedAll(), money: Math.max(0, balance - keepBack()), limit: allowed(), price: shop.price, stock: shop.items("buy"), sells: forSale(shop), can: o.own.possible, raw, smelts, pace: o.pace }); p.balance = balance; claim([...p.buy, ...p.earn?.list || []], 45 * 60000); return p;   // in the same breath, before another bot looks
  }
  async function buyAll(shop, l, i) {
    let got = 0; const t0 = now(); for (const b of l) {
      const most = Math.min(b.cost * 1.1, allowed()); if (!(most > 0)) break; held().set(id, most); let r; try { r = await shop.buy(id, b.item, b.count, { maxCost: most, purpose: o.purpose, ...io(i) }); } finally { held().delete(id); }
      got += r.got; if (r.got) log("info", `bought ${r.got} ${words(b.item)} for ${r.spent}${b.for ? `, for ${words(b.for)}` : ""}`); if (r.code) { log("info", `buying ${words(b.item)}: ${r.why}`); if (/^(place|no-shop)$/.test(r.code)) { later = now() + 30 * 60000; break; } if (!r.got) tell([{ item: b.item, way: "none", why: r.why }]); if (r.code === "full") break; }
    }
    const orders = l.reduce((n, b) => n + Math.ceil(b.count / (shop.price(b.item).step || 64)), 0); if (got && orders) o.pace.note("$order", (now() - t0) / 1000, orders); return got;
  }
  // Before it goes gathering. Resolves { got: how many things it bought, earn: what to gather and sell first, away: /shop took it somewhere } or null when the shop has no part in it.
  async function before(list, { mayGo = true } = {}) {
    const shop = S(); if (!shop || now() < later || !list.length) return null; const st = shop.state?.(); if (!mayGo && !st?.ok) { if (st?.code === "unread") team.shopWhy = "Nobody has read the shop yet, and a bot that can't get back by itself doesn't try: on some servers /shop teleports. Press \"Read the shop now\" on the Shop page once"; return null; }
    const l = await shop.look(id, io()); if (!l.ok) { later = now() + (l.code === "later" ? 60000 : 30 * 60000); team.shopWhy = l.why; return { got: 0, earn: null, away: l.code === "place" }; } team.shopWhy = null;
    const key = JSON.stringify(list.map(x => x.item).sort()); if (asked.key === key && now() < asked.until) return { got: 0, earn: null, away: false, cannot: asked.cannot };
    let p = await plan(shop, list); if (!p) { asked = { key, until: now() + 5 * 60000, cannot: [] }; return null; } const wants = p.notes.some(n => n.way === "earn" || (n.way === "none" && /too little money/.test(n.why))); if (wants && await sellSpare(shop, p.earn?.money) > 0) p = await plan(shop, list) || p; tell(p.notes);
    let got = 0; try { if (p.buy.length) got = await buyAll(shop, p.buy); } finally { o.tellTeam?.(); claim([...p.buy.filter(b => b.for && got), ...p.earn?.list || []], p.earn ? 45 * 60000 : 20 * 60000); } const cannot = p.cannot.map(x => x.item); if (!got && !p.earn) asked = { key, until: now() + 5 * 60000, cannot };   // the same question again so soon has the same answer
    return { got, earn: p.earn, away: false, cannot };
  }
  // Out there, with its tools made: gathers what sells well, sells it on the spot, and buys what that was for.
  async function earn(e, list, io_) {
    const shop = S(); if (!shop) return 0; const had = o.carried(e.item), free = Math.max(1, bot.inventory.emptySlotCount() - 4), n = Math.min(e.count, free * 64); log("info", `gathers ${n} ${words(e.item)} to sell, ${words(list[0]?.item || "things")} costs more than it has`);
    try { await o.own.gatherFor(e.item, n, io_); } catch (x) { io_.check(); log("info", `for money: ${x.message}`); }
    const r = o.carried(e.item) - had; if (r <= 0) return 0; const s = await shop.sell(id, e.item, r, { purpose: o.purpose, ...io(io_) }); if (s.code) log("warn", `selling ${words(e.item)}: ${s.why}`); if (!s.sold) { sellable.at = 0; return 0; }
    const p = await plan(shop, list, io_); try { return p?.buy.length ? await buyAll(shop, p.buy, io_) : 0; } finally { o.tellTeam?.(); claim((p?.buy || []).filter(b => b.for), 20 * 60000); }
  }
  return { on: () => !!S(), sells, open, before, earn, sellSpare: async () => { const shop = S(); return shop && shop.state?.().ok && now() >= later ? sellSpare(shop) : 0; } };
}
module.exports = { choose, createPace, createBuyer, took };
