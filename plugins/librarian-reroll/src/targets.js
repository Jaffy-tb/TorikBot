// Which books the hall is to have, and whether an offer is good enough for one of them.
const books = require("./core-lib")("trade").books;
// Vanilla books librarians never sell. (Other books come from the server's own list.)
const NOT_SOLD = new Set(["soul_speed", "swift_sneak", "wind_burst"]);
const DOUBLE = new Set(["mending", "frost_walker", "binding_curse", "vanishing_curse"]);   // cost twice as much in the game
const CAP = 64;
// Tries without a find after which "a good price" starts to give way, and after which any price will do.
const PATIENCE = [150, 450];
const strip = v => String(v ?? "").toLowerCase().replace(/^minecraft:/, "");

// What the game asks for a book of this level: from 2 + 3 per level, up to 6 + 13 per level emeralds.
function priceRange(level, double = false) {
  const k = double ? 2 : 1; return [Math.min(CAP, (2 + 3 * level) * k), Math.min(CAP, (6 + 13 * level) * k)];
}
// The "tradeable" and "double price" enchantments from the server's tags packet, as sets of ids.
function readTags(packet, registry) {
  const group = (packet?.tags || []).find(t => strip(t.tagType) === "enchantment"); if (!group || !registry?.length) return null;
  const of = name => { const t = (group.tags || []).find(t => strip(t.tagName) === name); return t ? t.entries.map(i => registry[i]?.id).filter(Boolean) : null; };
  const tradeable = of("tradeable"); return tradeable?.length ? { tradeable, double: of("double_trade_price") || [] } : null;
}
// Every book that can be wanted: [{ key, name, max, double, custom, sold }]. server: { list: [{ id, name, max }], tradeable, double };
// seen: { key: { name, max } }, books found on offer that the server's lists don't mention.
function catalogue(server, seen = {}) {
  const list = server?.list?.length ? server.list : books.ALL.map(id => ({ id, name: books.displayName(id), max: books.MAX[id] }));
  const sold = server?.tradeable?.length ? new Set(server.tradeable) : null, twice = server?.double?.length ? new Set(server.double) : DOUBLE, out = new Map();
  for (const e of list) out.set(books.key(e.name), { key: books.key(e.name), name: e.name, max: e.max || 1, double: twice.has(e.id), custom: !books.MAX[e.id], sold: sold ? sold.has(e.id) : !NOT_SOLD.has(e.id) });
  for (const [k, e] of Object.entries(seen)) { const o = out.get(k); if (o) { o.sold = true; o.max = Math.max(o.max, e.max || 1); } else out.set(k, { key: k, name: e.name, max: e.max || 1, double: false, custom: true, sold: true }); }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}
// The wanted ones, with the lowest level that will do. settings.books: { key: { skip } | { level } }.
function wanted(all, settings) {
  return all.filter(t => { const o = settings.books[t.key]; return o ? !o.skip : t.sold; }).map(t => {
    const own = settings.books[t.key]?.level, level = own || (settings.level === "any" ? 1 : settings.level === "near" ? Math.max(1, t.max - 1) : t.max);
    return { ...t, level: Math.min(level, t.max) };
  });
}
// The highest price that will do for a book of this level. dry: tries since the hall's last find.
function maxPrice(t, level, settings, dry = 0) {
  if (settings.price === "any") return Infinity;
  if (settings.price === "max") return settings.maxPrice;
  const [lo, hi] = priceRange(level, t.double), share = 0.5 + 0.5 * Math.min(1, Math.max(0, (dry - PATIENCE[0]) / (PATIENCE[1] - PATIENCE[0])));
  return share >= 1 ? Infinity : Math.floor(lo + (hi - lo) * share);
}
// The part of all prices for this book that is good enough (for the time estimate).
function priceShare(t, settings) {
  if (settings.price !== "max") return 1;   // "good" gives way in the end
  const [lo, hi] = priceRange(t.max, t.double); return Math.max(0.02, Math.min(1, (settings.maxPrice - lo + 1) / Math.max(1, hi - lo + 1)));
}

// A villager's offers in the form that is saved: what goes in, what comes out, and the book's enchantments.
function readOffers(offers, namer, known = []) {
  return offers.filter(o => o.in1 && o.out).map(o => {
    const r = { index: o.index, pay: o.in1.name, price: o.price, also: o.in2?.name || null, alsoCount: o.in2?.count || 0, gives: o.out.name, count: o.out.count, left: Math.max(0, o.maxUses - o.uses), used: o.uses };
    if (o.out.name === "enchanted_book") r.book = books.storedEnchants(o.out.raw || o.out, namer, known).map(e => ({ key: books.key(e.name), name: e.name, level: e.level, max: e.max }));
    return r;
  });
}
const isBook = o => o.gives === "enchanted_book" && o.pay === "emerald" && (!o.also || o.also === "book") && o.book?.length > 0;
// The best wanted book among the offers: { target, level, price } or null. The rarest first: high level, then cheap.
function match(offers, targets, settings, dry = 0) {
  const hits = [];
  for (const o of offers) if (isBook(o)) for (const e of o.book) {
    const t = targets.find(t => t.key === e.key); if (t && e.level >= t.level && o.price <= maxPrice(t, e.level, settings, dry)) hits.push({ target: t, level: e.level, price: o.price });
  }
  return hits.sort((a, b) => b.target.level - a.target.level || a.price - b.price)[0] || null;
}
const label = (name, level, max) => `${name}${max > 1 || level > 1 ? ` ${books.ROMAN[level] || level}` : ""}`;

// About how many more tries until every missing book has come up once: two in three new librarians
// offer a book, and all books and levels are equally likely.
function triesLeft(missing, total, settings) {
  const p = missing.map(t => (2 / 3) / Math.max(1, total) * ((t.max - t.level + 1) / t.max) * priceShare(t, settings)); if (!p.length) return 0;
  let sum = 0, n = 0; for (let step = 1; n < 5e6; step = Math.max(1, Math.floor(n / 20))) { const open = 1 - p.reduce((q, x) => q * (1 - Math.pow(1 - x, n)), 1); if (open < 0.005) break; sum += open * step; n += step; }
  return Math.round(sum);
}
module.exports = { books, catalogue, wanted, match, maxPrice, priceRange, readTags, readOffers, isBook, label, triesLeft, PATIENCE };
