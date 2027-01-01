// Which finished books are bought for the hall's own storage: a few copies of each, the ones it has fewest
// of first. The storage's list says what is there; what was put away a moment ago counts before it is on the list.
const targets = require("./targets");
const { ask } = require("./util");
const FRESH = 15 * 60000, DAY = 24 * 3600000, SHELF = 9, PER_SHELF = 3;   // a bookshelf costs about nine emeralds and breaks into three books

function createStock({ hall, store, storage, db, namer, bag = () => [], now = Date.now }) {
  // { key@level: { n: copies there must be, at } }. Kept with the hall: its job starts anew after every pause, and another bot may go on.
  const put = k => { const p = hall.counts().put?.[k]; return p && now() - p.at < FRESH ? p.n : 0; };
  const saw = more => hall.addCounts({ put: { ...Object.fromEntries(Object.entries(hall.counts().put || {}).filter(([, p]) => now() - p.at < FRESH)), ...more } });
  const bookOf = s => (s.offers || []).filter(targets.isBook).map(o => ({ o, e: o.book.find(e => e.key === s.target) || o.book[0] })).sort((a, b) => (b.e.key === s.target) - (a.e.key === s.target))[0] || null;
  const keyOf = e => `${e.key}@${e.level}`;
  // { key: [level of each copy] }, out of the storage's Storage and Drop-Off chests, the boxes in them and this bot's own bag.
  function stored() {
    const own = storage(), base = own && (own.db || (own.main ? db : null)), out = new Map(), names = hall.books().all.map(t => t.name), nameOf = namer(); if (!base) return null;
    const add = (e, n) => { const k = targets.books.key(e.name); if (!out.has(k)) out.set(k, []); for (let i = 0; i < n; i++) out.get(k).push(e.level); };
    for (const table of ["chest_contents", "shulker_contents"]) for (const r of ask(() => base.prepare(`SELECT t.count, t.item_json FROM ${table} t JOIN chests c ON c.id=t.chest_id WHERE t.item_name='enchanted_book' AND c.enabled=1 AND c.role IN ('storage','dropoff')`).all(), []) || []) {
      for (const e of ask(() => targets.books.storedEnchants(JSON.parse(r.item_json), nameOf, names), []) || []) { add(e, r.count); }
    }
    for (const i of ask(bag, []) || []) for (const e of ask(() => targets.books.storedEnchants(i, nameOf, names), []) || []) add(e, i.count || 1);
    return out;
  }
  // Every librarian that is locked on a book: { s, o: its offer, e: the book, have }. null: this hall has no storage.
  function list() {
    const there = stored(); if (!there) return null; const out = new Map();
    for (const s of hall.spots.values()) {
      if (s.state !== "locked" || s.farmer) continue; const b = bookOf(s); if (!b) continue; const k = keyOf(b.e), n = (there.get(b.e.key) || []).filter(l => l >= b.e.level).length;
      const had = out.get(k); if (had && had.o.price <= b.o.price) continue; out.set(k, { s, ...b, k, have: Math.max(n, put(k)) });
    }
    return [...out.values()];
  }
  // What was bought today, { at, n: { key@level: copies }, kit: { key@level: { now, all } } }: kit is what a kit needs of it now, and
  // needed all day. Not more than the wanted copies and the kit's a day, whatever the list says: the list learns of a book only once the
  // storage bot has looked into the Drop-Off, and a book it can't read or that went somewhere else would be bought again and again.
  const bought = () => { const b = hall.counts().bought; return b && now() - b.at < DAY ? b : { at: now(), n: {} }; };
  function asked(kit) {
    const b = bought(), was = b.kit || {}, all = { ...was };
    for (const k of new Set([...Object.keys(was), ...Object.keys(kit)])) { const n = kit[k] || 0, o = was[k] || { now: 0, all: 0 }; all[k] = { now: n, all: o.all + Math.max(0, n - o.now) }; }
    const next = { ...b, kit: all }; if (JSON.stringify(all) !== JSON.stringify(was)) hall.addCounts({ bought: next }); return next;
  }
  // Books bought today that are neither on the list nor in the kit: [{ x, n }]. Only what had time to get onto it.
  function gone() {
    const b = bought(); return (list() || []).map(x => ({ x, n: (b.n[x.k] || 0) - x.have - Math.max(0, (b.kit?.[x.k]?.all || 0) - (b.kit?.[x.k]?.now || 0)) })).filter(({ x, n }) => n > 0 && !put(x.k));
  }
  // What to buy with this many emeralds and this much room: [{ s, o, e, k, n }]. ready: books at hand to trade with.
  // first: librarians still wait for their book. Until all are locked one copy of each is enough, the emeralds are for them.
  function plan(emeralds, room, ready = 0, first = false) {
    const keep = first ? Math.min(1, hall.copies()) : hall.copies(), all = list(), kit = hall.kit?.() || {}; if (!keep || !all) return []; const { n: day, kit: need = {} } = asked(kit), limit = k => { const n = need[k]?.all || 0; return first ? Math.max(keep, n) : keep + n; };
    const open = all.filter(x => !(x.s.rests?.book > now())).map(x => ({ ...x, n: 0, most: Math.min(x.o.left || 1, limit(x.k) - (day[x.k] || 0)) })); let left = emeralds;
    // The books of a kit first. Until all of those are there the emeralds are for them, also while one is sold out.
    const lacks = x => Math.max(0, (kit[x.k] || 0) - x.have - (x.n || 0)), kitting = all.some(x => lacks(x) > 0);
    for (; room > 0; room--) {
      const next = open.filter(x => (kitting ? lacks(x) > 0 : x.have + x.n < keep) && x.n < x.most).sort((a, b) => lacks(b) - lacks(a) || a.have + a.n - b.have - b.n || a.o.price - b.o.price)[0];
      // Not enough for the one there are fewest of: it saves up, else the cheap ones would take all emeralds first.
      if (!next || next.o.price + (next.o.also && ready < next.o.alsoCount ? Math.ceil(next.o.alsoCount / PER_SHELF) * SHELF : 0) > left) break;
      left -= next.o.price; if (next.o.also) { if (ready < next.o.alsoCount) { const shelves = Math.ceil((next.o.alsoCount - ready) / PER_SHELF); left -= shelves * SHELF; ready += shelves * PER_SHELF; } ready -= next.o.alsoCount; } next.n++;
    }
    return open.filter(x => x.n);
  }
  function note(x, n) { saw({ [x.k]: { n: x.have + n, at: now() } }); const b = bought(); hall.addCounts({ bought: { ...b, n: { ...b.n, [x.k]: (b.n[x.k] || 0) + n } } }); }
  // Before the bot's books go into the Drop-Off: how many of each there are with them. Once they are in there call what comes back: they
  // are not in the bag any more and not on the list yet, however long the bot carried them.
  function stowing() {
    const names = hall.books().all.map(t => t.name), nameOf = namer(), there = stored(), n = {}; if (!there) return () => {};
    for (const i of bag()) for (const e of ask(() => targets.books.storedEnchants(i, nameOf, names), []) || []) { const key = targets.books.key(e.name); n[keyOf({ key, level: e.level })] = there.get(key).filter(l => l >= e.level).length; }
    return () => saw(Object.fromEntries(Object.entries(n).map(([k, c]) => [k, { n: Math.max(put(k), c), at: now() }])));
  }
  return { plan, list, note, gone, stowing };
}
module.exports = { createStock, SHELF, PER_SHELF };
